import { ImageIcon, ImagePlusIcon, XIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
	ACCEPTED_IMAGE_INPUT,
	checkImageFile,
	MAX_IMAGES_PER_ITEM,
	uploadItemImage,
} from "@/lib/inventory-images";

// The same file can be picked twice, so key by object identity.
const fileKeys = new WeakMap<File, string>();
function fileKey(file: File): string {
	let key = fileKeys.get(file);
	if (!key) {
		key = crypto.randomUUID();
		fileKeys.set(file, key);
	}
	return key;
}

/**
 * Image picker for an item that doesn't exist yet; the files are uploaded
 * with uploadPendingImages once it has been created.
 */
const CAP_TOAST_ID = "pending-images-cap";

export function PendingImagesField({
	files,
	onChange,
}: {
	files: File[];
	onChange: (files: File[]) => void;
}) {
	const inputId = useId();
	const inputRef = useRef<HTMLInputElement>(null);

	const add = (picked: File[]) => {
		const valid = picked.filter((file) => {
			const problem = checkImageFile(file);
			if (problem) toast.error(problem);
			return !problem;
		});
		const room = MAX_IMAGES_PER_ITEM - files.length;
		if (valid.length > room) {
			toast.warning(
				`Only the first ${room} image${room === 1 ? "" : "s"} were added: items can have at most ${MAX_IMAGES_PER_ITEM}`,
				{ id: CAP_TOAST_ID },
			);
		}
		onChange([...files, ...valid.slice(0, Math.max(0, room))]);
	};

	return (
		<div className="space-y-2">
			<div className="flex items-baseline justify-between">
				<span className="text-sm font-medium">
					Images <span className="text-muted-foreground">(optional)</span>
				</span>
				<span className="text-xs text-muted-foreground">
					{files.length}/{MAX_IMAGES_PER_ITEM}
				</span>
			</div>
			{files.length > 0 && (
				<ul className="grid grid-cols-3 gap-2 sm:grid-cols-5">
					{files.map((file, index) => (
						<PendingImageTile
							key={fileKey(file)}
							file={file}
							primary={index === 0}
							onRemove={() => onChange(files.filter((_, i) => i !== index))}
						/>
					))}
				</ul>
			)}
			<input
				ref={inputRef}
				id={inputId}
				type="file"
				accept={ACCEPTED_IMAGE_INPUT}
				multiple
				className="sr-only"
				tabIndex={-1}
				aria-hidden
				onChange={(e) => {
					add(Array.from(e.target.files ?? []));
					e.target.value = "";
				}}
			/>
			<Button
				type="button"
				variant="outline"
				size="sm"
				disabled={files.length >= MAX_IMAGES_PER_ITEM}
				onClick={() => inputRef.current?.click()}
			>
				<ImagePlusIcon className="mr-1 size-4" />
				Add images
			</Button>
			<p className="text-xs text-muted-foreground">
				JPEG, PNG, WebP or HEIC up to 10 MB. The first image is shown in lists.
			</p>
		</div>
	);
}

function PendingImageTile({
	file,
	primary,
	onRemove,
}: {
	file: File;
	primary: boolean;
	onRemove: () => void;
}) {
	// Created in the effect so StrictMode's mount/unmount/mount gets a live URL.
	const [url, setUrl] = useState<string | null>(null);
	const [previewFailed, setPreviewFailed] = useState(false);
	useEffect(() => {
		const objectUrl = URL.createObjectURL(file);
		setUrl(objectUrl);
		return () => URL.revokeObjectURL(objectUrl);
	}, [file]);

	return (
		<li className="relative aspect-square overflow-hidden rounded-md border bg-muted">
			{!url ? null : previewFailed ? (
				// Most browsers can't preview HEIC; it's converted on upload.
				<div className="flex size-full flex-col items-center justify-center gap-1 p-1 pt-4 text-center">
					<ImageIcon className="size-4 text-muted-foreground" />
					<span
						className="w-full truncate text-[10px] text-muted-foreground"
						title={file.name}
					>
						{file.name}
					</span>
				</div>
			) : (
				<img
					src={url}
					alt={file.name}
					className="size-full object-contain"
					onError={() => setPreviewFailed(true)}
				/>
			)}
			{primary && (
				<span className="absolute top-1 left-1 rounded bg-primary px-1 text-[10px] text-primary-foreground">
					Primary
				</span>
			)}
			<button
				type="button"
				onClick={onRemove}
				aria-label={`Remove ${file.name}`}
				className="absolute top-0.5 right-0.5 flex size-6 items-center justify-center rounded bg-background/90 shadow-sm hover:bg-background"
			>
				<XIcon className="size-3.5" />
			</button>
		</li>
	);
}

/** Uploads queued images in order, reporting progress in a single toast. */
export async function uploadPendingImages(
	itemId: string,
	itemName: string,
	files: File[],
): Promise<void> {
	if (files.length === 0) return;
	toast.dismiss(CAP_TOAST_ID);
	const toastId = toast.loading(
		`Uploading images for ${itemName} (0/${files.length})`,
	);
	const failures: string[] = [];
	let duplicates = 0;
	for (const [index, file] of files.entries()) {
		try {
			const result = await uploadItemImage(itemId, file);
			if (result.duplicate) duplicates++;
		} catch (error) {
			failures.push(
				`${file.name}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		toast.loading(
			`Uploading images for ${itemName} (${index + 1}/${files.length})`,
			{ id: toastId },
		);
	}
	const added = files.length - failures.length - duplicates;
	const skipped =
		duplicates > 0
			? `; ${duplicates} duplicate${duplicates === 1 ? "" : "s"} skipped`
			: "";
	if (failures.length === 0) {
		toast.success(
			`Added ${added} image${added === 1 ? "" : "s"} to ${itemName}${skipped}`,
			{ id: toastId },
		);
	} else {
		toast.error(
			`Added ${added} of ${files.length} images to ${itemName}; ${failures.length} failed${skipped}`,
			{ id: toastId, description: failures.join("\n"), duration: 15000 },
		);
	}
}
