import { trpc } from "@ecehive/trpc/client";
import { useQueryClient } from "@tanstack/react-query";
import { FileArchiveIcon, ImagesIcon, Loader2Icon } from "lucide-react";
import React from "react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthProvider";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import {
	ImageUploadError,
	MAX_IMAGES_PER_ITEM,
	uploadItemImage,
} from "@/lib/inventory-images";
import { checkPermissions } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import {
	classifyZipEntries,
	extractZipEntries,
	type ImportPlan,
	listZipEntries,
	lookUpSkus,
	type PlannedImage,
	type PlannedItem,
	planImport,
	skusToLookUp,
} from "@/lib/zip-image-import";

type Outcome = "added" | "duplicate" | "failed" | "cancelled";
type ResultRow = {
	path: string;
	sku: string;
	outcome: Outcome;
	error?: string;
	/** Failures a retry could fix (network, server, storage not configured) */
	retryable?: boolean;
};

type Phase =
	| { name: "pick" }
	| { name: "scanning" }
	| { name: "review"; plan: ImportPlan }
	| { name: "importing"; plan: ImportPlan; done: number; total: number }
	| { name: "done"; plan: ImportPlan; results: ResultRow[] };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function isRetryable(error: unknown): boolean {
	if (!(error instanceof ImageUploadError)) return true;
	return (
		error.status === 0 ||
		error.status >= 500 ||
		error.status === 412 ||
		error.status === 429
	);
}

export function ImportImagesDialog() {
	const [open, setOpen] = React.useState(false);
	const [zip, setZip] = React.useState<File | null>(null);
	const [phase, setPhase] = React.useState<Phase>({ name: "pick" });
	const [dragActive, setDragActive] = React.useState(false);
	const inputRef = React.useRef<HTMLInputElement>(null);
	const abortRef = React.useRef<AbortController | null>(null);
	const [cancelling, setCancelling] = React.useState(false);
	// zip path -> image id for everything this zip has added, across Cancel and
	// "Import the remaining" runs, so the final order covers all of them.
	const importedRef = React.useRef(new Map<string, string>());
	const queryClient = useQueryClient();

	const user = useAuth().user;
	const canImport = user && checkPermissions(user, ["inventory.items.update"]);
	const importing = phase.name === "importing";

	const reset = () => {
		abortRef.current?.abort();
		importedRef.current = new Map();
		setZip(null);
		setPhase({ name: "pick" });
	};

	const scan = async (file: File) => {
		if (!file.name.toLowerCase().endsWith(".zip")) {
			toast.error(`${file.name} isn't a .zip file`);
			return;
		}
		setZip(file);
		importedRef.current = new Map();
		setPhase({ name: "scanning" });
		try {
			const infos = await listZipEntries(file);
			if (infos.length === 0) {
				toast.error(`${file.name} is empty or isn't a valid zip file`);
				reset();
				return;
			}
			const { entries, skipped } = classifyZipEntries(infos);
			const matches = await lookUpSkus(skusToLookUp(entries), (skus) =>
				trpc.inventory.items.lookupBySkus.mutate({ skus }),
			);
			setPhase({ name: "review", plan: planImport(entries, matches, skipped) });
		} catch (error) {
			toast.error(
				`Couldn't read ${file.name}. Is it a valid zip file? (${error instanceof Error ? error.message : String(error)})`,
			);
			reset();
		}
	};

	// Uploads run in parallel (and retries come later), so they can land out of
	// order; put each item's imported images back in _N order afterwards.
	// Images the item already had stay first.
	const restoreOrder = async (plan: ImportPlan) => {
		for (const planned of plan.items) {
			const importedIds = planned.images
				.map((image) => importedRef.current.get(image.path))
				.filter((id): id is string => !!id);
			if (importedIds.length < 2) continue;
			const current = await trpc.inventory.images.list.query({
				itemId: planned.item.id,
			});
			// One may have been deleted in the meantime.
			const currentIds = new Set(current.map((i) => i.id));
			const newIds = importedIds.filter((id) => currentIds.has(id));
			const newSet = new Set(newIds);
			const desired = [
				...current.map((i) => i.id).filter((id) => !newSet.has(id)),
				...newIds,
			];
			if (desired.join() !== current.map((i) => i.id).join()) {
				await trpc.inventory.images.reorder.mutate({
					itemId: planned.item.id,
					imageIds: desired,
				});
			}
		}
	};

	const runImport = async (
		plan: ImportPlan,
		only?: Set<string>,
		earlier: ResultRow[] = [],
	) => {
		if (!zip) return;
		const queue = new Map<string, { item: PlannedItem; image: PlannedImage }>();
		for (const item of plan.items) {
			for (const image of item.images) {
				if (!only || only.has(image.path)) {
					queue.set(image.path, { item, image });
				}
			}
		}
		if (queue.size === 0) return;

		const controller = new AbortController();
		abortRef.current = controller;
		const results = new Map<string, ResultRow>();
		setCancelling(false);
		setPhase({ name: "importing", plan, done: 0, total: queue.size });

		const record = (row: ResultRow) => {
			results.set(row.path, row);
			setPhase({
				name: "importing",
				plan,
				done: results.size,
				total: queue.size,
			});
		};

		const handle = async (path: string, file: File | null, error?: string) => {
			const job = queue.get(path);
			if (!job || results.has(path)) return;
			const base = { path, sku: job.item.item.sku };
			if (!file) {
				record({ ...base, outcome: "failed", error });
				return;
			}
			if (controller.signal.aborted) {
				record({ ...base, outcome: "cancelled" });
				return;
			}
			// No abort signal: Cancel stops new uploads but lets started ones
			// finish, so the counts match what's on the server.
			try {
				const result = await uploadItemImage(job.item.item.id, file);
				if (!result.duplicate) importedRef.current.set(path, result.image.id);
				record({ ...base, outcome: result.duplicate ? "duplicate" : "added" });
			} catch (e) {
				record({
					...base,
					outcome: "failed",
					error: e instanceof Error ? e.message : String(e),
					retryable: isRetryable(e),
				});
			}
		};

		try {
			await extractZipEntries(
				zip,
				new Set(queue.keys()),
				(entry) =>
					"file" in entry
						? handle(entry.path, entry.file)
						: handle(entry.path, null, entry.error),
				{ concurrency: 3, signal: controller.signal },
			);
		} catch (error) {
			if (!controller.signal.aborted) {
				toast.error(
					`Import stopped: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		}

		for (const [path, job] of queue) {
			if (!results.has(path)) {
				results.set(
					path,
					controller.signal.aborted
						? { path, sku: job.item.item.sku, outcome: "cancelled" }
						: {
								path,
								sku: job.item.item.sku,
								outcome: "failed",
								error: "Not reached in the zip",
								retryable: true,
							},
				);
			}
		}

		try {
			await restoreOrder(plan);
		} catch (error) {
			toast.error(
				`Images were added, but their order couldn't be fixed: ${error instanceof Error ? error.message : String(error)}`,
			);
		}

		await queryClient.invalidateQueries({ queryKey: ["inventory", "items"] });
		setCancelling(false);
		setPhase({
			name: "done",
			plan,
			results: [
				...earlier.filter((row) => !results.has(row.path)),
				...results.values(),
			],
		});
	};

	const chooseZip = () => inputRef.current?.click();

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				// Closing mid-import would hide progress; Cancel first.
				if (!next && importing) return;
				setOpen(next);
				if (!next) reset();
			}}
		>
			<DialogTrigger asChild>
				<Button variant="outline" hidden={!canImport} title="Import Images">
					<ImagesIcon className="size-4" />
					<span className="hidden sm:inline">Import Images</span>
				</Button>
			</DialogTrigger>
			<DialogContent
				className="max-h-[90vh] overflow-y-auto sm:max-w-2xl"
				showCloseButton={!importing}
				onInteractOutside={(e) => importing && e.preventDefault()}
				onEscapeKeyDown={(e) => importing && e.preventDefault()}
			>
				<DialogHeader>
					<DialogTitle>Import Images from Zip</DialogTitle>
					<DialogDescription>
						Name each image after its item's SKU: <code>SKU.jpg</code> for the
						first image, then <code>SKU_2.jpg</code>, <code>SKU_3.jpg</code>,
						and so on. Images are added after an item's existing ones, up to{" "}
						{MAX_IMAGES_PER_ITEM} per item.
					</DialogDescription>
				</DialogHeader>

				<input
					ref={inputRef}
					type="file"
					accept=".zip,application/zip"
					className="sr-only"
					tabIndex={-1}
					aria-hidden
					onChange={(e) => {
						const file = e.target.files?.[0];
						e.target.value = "";
						if (file) void scan(file);
					}}
				/>

				{phase.name === "pick" && (
					// biome-ignore lint/a11y/noStaticElementInteractions: drop target; the button inside is the accessible control
					<div
						className={cn(
							"flex flex-col items-center gap-3 rounded-lg border-2 border-dashed p-8 text-center",
							dragActive ? "border-primary bg-primary/5" : "border-border",
						)}
						onDragOver={(e) => {
							e.preventDefault();
							setDragActive(true);
						}}
						onDragLeave={() => setDragActive(false)}
						onDrop={(e) => {
							e.preventDefault();
							setDragActive(false);
							const file = e.dataTransfer.files?.[0];
							if (file) void scan(file);
						}}
					>
						<FileArchiveIcon className="size-10 text-muted-foreground" />
						<Button variant="outline" onClick={chooseZip}>
							Choose zip file
						</Button>
						<p className="text-sm text-muted-foreground">
							or drop it here. JPEG, PNG, WebP or HEIC, up to 10 MB per image.
							Folders inside the zip are fine.
						</p>
					</div>
				)}

				{phase.name === "scanning" && (
					<div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
						<Loader2Icon className="size-4 animate-spin" />
						Reading {zip?.name}…
					</div>
				)}

				{phase.name === "review" && <PlanSummary plan={phase.plan} />}

				{phase.name === "importing" && (
					<div className="space-y-2 py-4">
						<Progress
							value={(phase.done / phase.total) * 100}
							aria-label="Import progress"
						/>
						<p className="text-sm text-muted-foreground" aria-live="polite">
							{cancelling
								? `Cancelling: finishing the uploads already in progress (${phase.done} of ${phase.total} done).`
								: `Uploaded ${phase.done} of ${phase.total}. Keep this tab open until it finishes.`}
						</p>
					</div>
				)}

				{phase.name === "done" && (
					<ResultSummary plan={phase.plan} results={phase.results} />
				)}

				<DialogFooter>
					{phase.name === "review" && (
						<>
							<Button
								variant="outline"
								onClick={() => {
									reset();
									chooseZip();
								}}
							>
								Choose another zip
							</Button>
							{phase.plan.items.some((i) => i.images.length > 0) && (
								<Button onClick={() => void runImport(phase.plan)}>
									Import{" "}
									{plural(
										phase.plan.items.reduce((n, i) => n + i.images.length, 0),
										"image",
									)}
								</Button>
							)}
						</>
					)}
					{phase.name === "importing" && (
						<Button
							variant="outline"
							disabled={cancelling}
							onClick={() => {
								setCancelling(true);
								abortRef.current?.abort();
							}}
						>
							{cancelling ? "Cancelling…" : "Cancel"}
						</Button>
					)}
					{phase.name === "done" && (
						<DoneActions
							results={phase.results}
							onRetry={(paths) =>
								void runImport(phase.plan, paths, phase.results)
							}
							onClose={() => {
								setOpen(false);
								reset();
							}}
						/>
					)}
					{phase.name === "pick" && (
						<Button variant="outline" onClick={() => setOpen(false)}>
							Cancel
						</Button>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function DoneActions({
	results,
	onRetry,
	onClose,
}: {
	results: ResultRow[];
	onRetry: (paths: Set<string>) => void;
	onClose: () => void;
}) {
	const cancelled = results.filter((r) => r.outcome === "cancelled");
	const retryable = results.filter(
		(r) => r.outcome === "failed" && r.retryable,
	);
	return (
		<>
			{cancelled.length > 0 && (
				<Button
					variant="outline"
					onClick={() =>
						onRetry(new Set([...cancelled, ...retryable].map((r) => r.path)))
					}
				>
					Import the remaining {cancelled.length + retryable.length}
				</Button>
			)}
			{cancelled.length === 0 && retryable.length > 0 && (
				<Button
					variant="outline"
					onClick={() => onRetry(new Set(retryable.map((r) => r.path)))}
				>
					Retry {plural(retryable.length, "failed upload")}
				</Button>
			)}
			<Button onClick={onClose}>Done</Button>
		</>
	);
}

function PlanSummary({ plan }: { plan: ImportPlan }) {
	const imageCount = plan.items.reduce((n, i) => n + i.images.length, 0);
	const overLimit = plan.items.flatMap((i) =>
		i.overLimit.map((image) => `${image.path} (${i.item.sku})`),
	);
	return (
		<div className="min-w-0 space-y-4 text-sm">
			{imageCount > 0 ? (
				<p>
					Up to <strong>{plural(imageCount, "image")}</strong> will be added to{" "}
					<strong>{plural(plan.items.length, "item")}</strong>. Pictures an item
					already has are skipped.
				</p>
			) : (
				<p>
					Nothing in this zip can be imported. Check that the file names match
					your items' SKUs.
				</p>
			)}
			{plan.items.length > 0 && (
				<details open={plan.items.length <= 5}>
					<summary className="cursor-pointer text-muted-foreground">
						Matched items
					</summary>
					<ul className="mt-2 max-h-48 space-y-1 overflow-y-auto">
						{plan.items.map((i) => (
							<li key={i.item.id}>
								<div className="flex justify-between gap-4">
									<span className="min-w-0 truncate">
										<span className="font-mono">{i.item.sku}</span> ·{" "}
										{i.item.name}
									</span>
									<span className="shrink-0 text-muted-foreground">
										+{i.images.length}
										{i.item.imageCount > 0 ? ` (has ${i.item.imageCount})` : ""}
									</span>
								</div>
								<div className="truncate font-mono text-xs text-muted-foreground">
									{i.images.map((image) => image.fileName).join(", ")}
								</div>
							</li>
						))}
					</ul>
				</details>
			)}
			<FileList
				title={`${plural(plan.unmatched.length, "file")} ${plan.unmatched.length === 1 ? "doesn't" : "don't"} match any SKU and will be skipped`}
				files={plan.unmatched.map((e) => e.path.replaceAll("\\", "/"))}
				tone="warning"
			/>
			<FileList
				title={`${plural(overLimit.length, "image")} would go over the ${MAX_IMAGES_PER_ITEM}-image limit and will be skipped`}
				files={overLimit}
				tone="warning"
			/>
			<FileList
				title={`${plural(plan.skipped.length, "file")} can't be imported`}
				files={plan.skipped.map((s) => `${s.path}: ${s.reason}`)}
			/>
		</div>
	);
}

function ResultSummary({
	plan,
	results,
}: {
	plan: ImportPlan;
	results: ResultRow[];
}) {
	const by = (outcome: Outcome) => results.filter((r) => r.outcome === outcome);
	const failed = by("failed");
	const cancelled = by("cancelled");
	const overLimit = plan.items.flatMap((i) =>
		i.overLimit.map((image) => `${image.path} (over the limit)`),
	);
	const skipped = [
		...plan.unmatched.map(
			(e) => `${e.path.replaceAll("\\", "/")}: no matching SKU`,
		),
		...overLimit,
		...plan.skipped.map((s) => `${s.path}: ${s.reason}`),
	];
	return (
		<div className="min-w-0 space-y-3 text-sm">
			{cancelled.length > 0 && (
				<p className="text-amber-700 dark:text-amber-500">
					Import cancelled; {plural(cancelled.length, "image")}{" "}
					{cancelled.length === 1 ? "wasn't" : "weren't"} uploaded.
				</p>
			)}
			<ul className="grid grid-cols-2 gap-2 sm:grid-cols-4">
				<Stat label="Added" value={by("added").length} />
				<Stat label="Already there" value={by("duplicate").length} />
				<Stat label="Failed" value={failed.length} danger={failed.length > 0} />
				<Stat label="Skipped" value={skipped.length} />
			</ul>
			<FileList
				title={`${failed.length} failed`}
				files={failed.map(
					(r) => `${r.path.replaceAll("\\", "/")}: ${r.error ?? "failed"}`,
				)}
				tone="danger"
				open
			/>
			<FileList
				title={`${by("duplicate").length} already on the item`}
				files={by("duplicate").map(
					(r) => `${r.path.replaceAll("\\", "/")} (${r.sku})`,
				)}
			/>
			<FileList
				title={`${skipped.length} skipped`}
				files={skipped}
				tone="warning"
			/>
		</div>
	);
}

function Stat({
	label,
	value,
	danger,
}: {
	label: string;
	value: number;
	danger?: boolean;
}) {
	return (
		<li className="rounded-md border p-2">
			<div
				className={cn("text-lg font-semibold", danger && "text-destructive")}
			>
				{value}
			</div>
			<div className="text-xs text-muted-foreground">{label}</div>
		</li>
	);
}

function FileList({
	title,
	files,
	tone,
	open,
}: {
	title: string;
	files: string[];
	tone?: "warning" | "danger";
	open?: boolean;
}) {
	if (files.length === 0) return null;
	return (
		<details open={open}>
			<summary
				className={cn(
					"cursor-pointer",
					tone === "warning" && "text-amber-700 dark:text-amber-500",
					tone === "danger" && "text-destructive",
				)}
			>
				{title}
			</summary>
			<ul className="mt-1 max-h-40 overflow-y-auto font-mono text-xs text-muted-foreground">
				{files.map((file) => (
					<li key={file} className="break-all">
						{file}
					</li>
				))}
			</ul>
		</details>
	);
}
