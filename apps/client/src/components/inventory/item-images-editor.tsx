import {
	closestCenter,
	DndContext,
	type DragEndEvent,
	KeyboardSensor,
	MouseSensor,
	TouchSensor,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import {
	arrayMove,
	rectSortingStrategy,
	SortableContext,
	sortableKeyboardCoordinates,
	useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { trpc } from "@ecehive/trpc/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	ExpandIcon,
	ImagePlusIcon,
	StarIcon,
	Trash2Icon,
	TriangleAlertIcon,
	XIcon,
} from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import {
	ACCEPTED_IMAGE_INPUT,
	checkImageFile,
	type ItemImage,
	itemImagesQueryKey,
	MAX_IMAGES_PER_ITEM,
	uploadItemImage,
} from "@/lib/inventory-images";
import { cn } from "@/lib/utils";
import { ItemGalleryDialog } from "./item-gallery-dialog";

type PendingUpload = {
	key: string;
	name: string;
	progress: number;
	error?: string;
};

type ItemImagesEditorProps = {
	itemId: string;
	itemName: string;
	canEdit: boolean;
};

export function ItemImagesEditor({
	itemId,
	itemName,
	canEdit,
}: ItemImagesEditorProps) {
	const queryClient = useQueryClient();
	const inputId = useId();
	const inputRef = useRef<HTMLInputElement>(null);
	const [pending, setPending] = useState<PendingUpload[]>([]);
	const [isDragOver, setIsDragOver] = useState(false);
	const [galleryIndex, setGalleryIndex] = useState<number | null>(null);
	const [confirmDelete, setConfirmDelete] = useState<ItemImage | null>(null);
	const [isReordering, setIsReordering] = useState(false);
	const queueRef = useRef<Promise<void>>(Promise.resolve());

	const mountedRef = useRef(false);
	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);

	// Escape should only cancel the drag. The surrounding sheet closes on it too
	// unless it's already prevented, and listens on document in the capture phase.
	useEffect(() => {
		if (!isReordering) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") e.preventDefault();
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [isReordering]);

	const queryKey = itemImagesQueryKey(itemId);
	const { data: images = [], isLoading } = useQuery({
		queryKey,
		queryFn: () => trpc.inventory.images.list.query({ itemId }),
	});

	const refresh = useCallback(
		() => queryClient.invalidateQueries({ queryKey: ["inventory", "items"] }),
		[queryClient],
	);

	const reorderMutation = useMutation({
		mutationFn: (imageIds: string[]) =>
			trpc.inventory.images.reorder.mutate({ itemId, imageIds }),
		onError: (error) => {
			toast.error(`Could not reorder images: ${error.message}`);
		},
		onSettled: refresh,
	});

	const deleteMutation = useMutation({
		mutationFn: (imageId: string) =>
			trpc.inventory.images.delete.mutate({ itemId, imageId }),
		onError: (error) => {
			toast.error(`Could not delete image: ${error.message}`);
		},
		onSettled: refresh,
	});

	const activeUploads = pending.filter((upload) => !upload.error).length;
	const slotsLeft = MAX_IMAGES_PER_ITEM - images.length - activeUploads;

	const updatePending = (key: string, patch: Partial<PendingUpload>) =>
		setPending((list) =>
			list.map((upload) =>
				upload.key === key ? { ...upload, ...patch } : upload,
			),
		);

	const addFiles = (files: File[]) => {
		if (!canEdit || files.length === 0) return;

		const accepted: File[] = [];
		for (const file of files) {
			const problem = checkImageFile(file);
			if (problem) {
				toast.error(problem);
			} else {
				accepted.push(file);
			}
		}

		const toUpload = accepted.slice(0, Math.max(0, slotsLeft));
		const skipped = accepted.length - toUpload.length;
		if (skipped > 0) {
			toast.warning(
				`${skipped} image${skipped === 1 ? "" : "s"} not added: items can have at most ${MAX_IMAGES_PER_ITEM}`,
			);
		}

		const queued = toUpload.map((file) => ({
			file,
			key: `${file.name}-${crypto.randomUUID()}`,
		}));
		setPending((list) => [
			...list,
			...queued.map(({ key, file }) => ({ key, name: file.name, progress: 0 })),
		]);

		// One at a time: HEIC decoding is CPU heavy and order should follow selection.
		for (const { file, key } of queued) {
			queueRef.current = queueRef.current.then(async () => {
				try {
					const result = await uploadItemImage(itemId, file, {
						onProgress: (progress) => updatePending(key, { progress }),
					});
					if (result.duplicate) {
						toast.info(`${file.name} is already one of this item's images`);
					}
					setPending((list) => list.filter((upload) => upload.key !== key));
					await refresh();
				} catch (error) {
					const message =
						error instanceof Error ? error.message : String(error);
					updatePending(key, { error: message });
					// Uploads carry on after the sheet closes, where the tile can't show this.
					if (!mountedRef.current) {
						toast.error(`${file.name} wasn't added to ${itemName}: ${message}`);
					}
				}
			});
		}
	};

	const sensors = useSensors(
		useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
		// Press and hold, so a swipe over the images still scrolls the sheet.
		useSensor(TouchSensor, {
			activationConstraint: { delay: 200, tolerance: 8 },
		}),
		useSensor(KeyboardSensor, {
			coordinateGetter: sortableKeyboardCoordinates,
		}),
	);

	const applyOrder = (next: ItemImage[]) => {
		queryClient.setQueryData(
			queryKey,
			next.map((image, position) => ({ ...image, position })),
		);
		reorderMutation.mutate(next.map((image) => image.id));
	};

	// Announce positions, not image ids, to screen readers.
	const positionOf = (id: string | number) =>
		images.findIndex((image) => image.id === id) + 1;
	const announcements = {
		onDragStart: ({ active }: { active: { id: string | number } }) =>
			`Picked up image ${positionOf(active.id)} of ${images.length}`,
		onDragOver: ({ over }: { over: { id: string | number } | null }) =>
			over ? `Over position ${positionOf(over.id)}` : undefined,
		onDragEnd: ({ over }: { over: { id: string | number } | null }) =>
			over
				? `Image moved to position ${positionOf(over.id)}`
				: "Image dropped back in place",
		onDragCancel: () => "Reordering cancelled",
	};

	const handleDragEnd = ({ active, over }: DragEndEvent) => {
		setIsReordering(false);
		if (!over || active.id === over.id) return;
		const from = images.findIndex((image) => image.id === active.id);
		const to = images.findIndex((image) => image.id === over.id);
		if (from < 0 || to < 0) return;
		applyOrder(arrayMove(images, from, to));
	};

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: drop target; the button inside is the accessible control
		<div
			className="space-y-3"
			onDragOver={(e) => {
				if (!canEdit || !e.dataTransfer.types.includes("Files")) return;
				e.preventDefault();
				setIsDragOver(true);
			}}
			onDragLeave={(e) => {
				if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
					setIsDragOver(false);
				}
			}}
			onDrop={(e) => {
				if (!canEdit || !e.dataTransfer.types.includes("Files")) return;
				e.preventDefault();
				setIsDragOver(false);
				addFiles(Array.from(e.dataTransfer.files));
			}}
		>
			<div className="flex items-baseline justify-between">
				<span className="text-sm font-medium">Images</span>
				<span className="text-xs text-muted-foreground">
					{images.length + activeUploads}/{MAX_IMAGES_PER_ITEM}
					{activeUploads > 0
						? ` · ${activeUploads} uploading`
						: canEdit && images.length > 1
							? " · drag or use the star to reorder"
							: ""}
				</span>
			</div>

			{isLoading ? (
				<div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
					<Skeleton className="aspect-square" />
					<Skeleton className="aspect-square" />
				</div>
			) : (
				<DndContext
					sensors={sensors}
					collisionDetection={closestCenter}
					onDragStart={() => setIsReordering(true)}
					onDragCancel={() => setIsReordering(false)}
					onDragEnd={handleDragEnd}
					accessibility={{
						announcements,
						screenReaderInstructions: {
							draggable:
								"To reorder, press Space, use the arrow keys to move, then Space again to drop. Escape cancels.",
						},
					}}
				>
					<SortableContext
						items={images.map((image) => image.id)}
						strategy={rectSortingStrategy}
					>
						<ul className="grid grid-cols-3 gap-2 sm:grid-cols-5">
							{images.map((image, index) => (
								<SortableImageTile
									key={image.id}
									image={image}
									index={index}
									itemName={itemName}
									canEdit={canEdit}
									// Reordering while an upload is landing would send a stale list.
									canReorder={canEdit && activeUploads === 0}
									onView={() => setGalleryIndex(index)}
									onMakePrimary={() => applyOrder(arrayMove(images, index, 0))}
									onDelete={() => setConfirmDelete(image)}
								/>
							))}
							{pending.map((upload) => (
								<li
									key={upload.key}
									className={cn(
										"relative flex aspect-square flex-col items-center justify-center gap-1 rounded-md border p-2 text-center",
										upload.error && "border-destructive",
									)}
								>
									{upload.error ? (
										<>
											<TriangleAlertIcon className="size-4 shrink-0 text-destructive" />
											<span
												className="w-full truncate text-[10px] font-medium"
												title={upload.name}
											>
												{upload.name}
											</span>
											<span
												className="line-clamp-4 text-[10px] leading-tight text-destructive"
												title={upload.error}
											>
												{upload.error}
											</span>
											<button
												type="button"
												className="absolute top-0.5 right-0.5 flex size-6 items-center justify-center rounded hover:bg-accent"
												onClick={() =>
													setPending((list) =>
														list.filter((u) => u.key !== upload.key),
													)
												}
												aria-label={`Dismiss error for ${upload.name}`}
											>
												<XIcon className="size-3" />
											</button>
										</>
									) : (
										<>
											<span
												className="w-full truncate text-[10px] text-muted-foreground"
												title={upload.name}
											>
												{upload.name}
											</span>
											<Progress
												value={upload.progress * 100}
												className="h-1.5"
												aria-label={`Uploading ${upload.name}`}
											/>
											<span className="text-[10px] text-muted-foreground">
												{upload.progress < 1 ? "Uploading" : "Processing"}
											</span>
										</>
									)}
								</li>
							))}
						</ul>
					</SortableContext>
				</DndContext>
			)}

			{canEdit && (
				<div
					className={cn(
						"flex flex-col items-center gap-2 rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground transition-colors",
						isDragOver && "border-primary bg-primary/5",
						slotsLeft <= 0 && "opacity-60",
					)}
				>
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
							addFiles(Array.from(e.target.files ?? []));
							e.target.value = "";
						}}
					/>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={slotsLeft <= 0}
						onClick={() => inputRef.current?.click()}
					>
						<ImagePlusIcon className="mr-1 size-4" />
						Add images
					</Button>
					<span className="text-xs">
						{slotsLeft > 0
							? "or drop them here · JPEG, PNG, WebP or HEIC up to 10 MB"
							: activeUploads > 0
								? "No free slots left while these uploads finish"
								: `This item has the maximum of ${MAX_IMAGES_PER_ITEM} images`}
					</span>
				</div>
			)}

			<ItemGalleryDialog
				itemId={itemId}
				itemName={itemName}
				open={galleryIndex !== null}
				onOpenChange={(open) => !open && setGalleryIndex(null)}
				initialIndex={galleryIndex ?? 0}
			/>

			{/* Dialog, not AlertDialog: it shares the Sheet's Radix package, so
			    focus trapping and Escape stack correctly inside the sheet. */}
			<Dialog
				open={confirmDelete !== null}
				onOpenChange={(open) => !open && setConfirmDelete(null)}
			>
				<DialogContent role="alertdialog" showCloseButton={false}>
					<DialogHeader>
						<DialogTitle>Delete this image?</DialogTitle>
						<DialogDescription>
							It is removed from {itemName} and can't be recovered.
						</DialogDescription>
					</DialogHeader>
					{confirmDelete && (
						<img
							src={confirmDelete.thumbnailUrl}
							alt=""
							className="mx-auto max-h-32 rounded-md object-contain"
						/>
					)}
					<DialogFooter>
						<DialogClose asChild>
							<Button variant="outline">Cancel</Button>
						</DialogClose>
						<Button
							variant="destructive"
							onClick={() => {
								if (confirmDelete) deleteMutation.mutate(confirmDelete.id);
								setConfirmDelete(null);
							}}
						>
							Delete
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</div>
	);
}

type SortableImageTileProps = {
	image: ItemImage;
	index: number;
	itemName: string;
	canEdit: boolean;
	canReorder: boolean;
	onView: () => void;
	onMakePrimary: () => void;
	onDelete: () => void;
};

function SortableImageTile({
	image,
	index,
	itemName,
	canEdit,
	canReorder,
	onView,
	onMakePrimary,
	onDelete,
}: SortableImageTileProps) {
	const {
		attributes,
		listeners,
		setNodeRef,
		transform,
		transition,
		isDragging,
	} = useSortable({ id: image.id, disabled: !canReorder });
	const position = index + 1;

	return (
		<li
			ref={setNodeRef}
			style={{ transform: CSS.Transform.toString(transform), transition }}
			className={cn(
				"group relative aspect-square overflow-hidden rounded-md border bg-muted",
				isDragging && "z-10 shadow-lg ring-2 ring-primary",
				canReorder &&
					"cursor-grab touch-manipulation select-none [-webkit-touch-callout:none] active:cursor-grabbing",
			)}
			{...attributes}
			{...listeners}
			aria-roledescription={canReorder ? "sortable image" : undefined}
			aria-label={`${itemName} image ${position}${index === 0 ? " (primary)" : ""}`}
		>
			<img
				src={image.thumbnailUrl}
				alt=""
				className="size-full object-contain"
				draggable={false}
				loading="lazy"
			/>
			{index === 0 && (
				<Badge className="pointer-events-none absolute bottom-1 left-1 px-1 py-0 text-[10px]">
					Primary
				</Badge>
			)}
			{/* Hover-reveal only where hovering is possible; touch screens always show them. */}
			<div className="absolute top-1 right-1 flex gap-0.5 transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100">
				<TileButton label={`View image ${position} larger`} onClick={onView}>
					<ExpandIcon className="size-3.5" />
				</TileButton>
				{canReorder && index > 0 && (
					<TileButton
						label={`Make image ${position} primary`}
						onClick={onMakePrimary}
					>
						<StarIcon className="size-3.5" />
					</TileButton>
				)}
				{canEdit && (
					<TileButton
						label={`Delete image ${position}`}
						onClick={onDelete}
						destructive
					>
						<Trash2Icon className="size-3.5" />
					</TileButton>
				)}
			</div>
		</li>
	);
}

function TileButton({
	label,
	onClick,
	destructive,
	children,
}: {
	label: string;
	onClick: () => void;
	destructive?: boolean;
	children: React.ReactNode;
}) {
	return (
		<button
			type="button"
			title={label}
			aria-label={label}
			// Keep presses and the drag keys (Space/Enter) from starting a drag on
			// the tile; other keys such as Escape must still bubble.
			onMouseDown={(e) => e.stopPropagation()}
			onTouchStart={(e) => e.stopPropagation()}
			onKeyDown={(e) => {
				if (e.key === " " || e.key === "Enter") e.stopPropagation();
			}}
			onClick={(e) => {
				e.stopPropagation();
				onClick();
			}}
			className={cn(
				"flex size-6 items-center justify-center rounded bg-background/90 shadow-sm hover:bg-background",
				destructive && "text-destructive",
			)}
		>
			{children}
		</button>
	);
}
