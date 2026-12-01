import { trpc } from "@ecehive/trpc/client";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeftIcon, ChevronRightIcon, ImageOffIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { itemImagesQueryKey } from "@/lib/inventory-images";
import { cn } from "@/lib/utils";
import { ZoomableImage } from "./zoomable-image";

// Only for rows written without dimensions; every stored image has them.
const FALLBACK_DIMENSION = 1600;

type ItemGalleryDialogProps = {
	itemId: string;
	itemName: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	initialIndex?: number;
};

export function ItemGalleryDialog({
	itemId,
	itemName,
	open,
	onOpenChange,
	initialIndex = 0,
}: ItemGalleryDialogProps) {
	// swiped is set when a swipe led to this image, so it slides in from that side.
	const [{ index, swiped }, setShown] = useState<{
		index: number;
		swiped?: 1 | -1;
	}>({ index: initialIndex });
	// Opened from state rather than a DialogTrigger, so Radix doesn't know
	// where focus should go back to.
	const openerRef = useRef<HTMLElement | null>(null);
	if (open && !openerRef.current && typeof document !== "undefined") {
		openerRef.current = document.activeElement as HTMLElement | null;
	}

	const { data: images, isLoading } = useQuery({
		queryKey: itemImagesQueryKey(itemId),
		queryFn: () => trpc.inventory.images.list.query({ itemId }),
		enabled: open,
	});

	useEffect(() => {
		if (open) setShown({ index: initialIndex });
	}, [open, initialIndex]);

	const count = images?.length ?? 0;
	const current = images?.[Math.min(index, count - 1)];
	const step = (delta: 1 | -1, swiped?: 1 | -1) =>
		count > 0 &&
		setShown((s) => ({ index: (s.index + delta + count) % count, swiped }));
	const stepRef = useRef(step);
	stepRef.current = step;

	// Document-level so the arrows keep working when focus has left the
	// dialog (e.g. to <body> after a click on the image).
	useEffect(() => {
		if (!open) return;
		const onKeyDown = (e: KeyboardEvent) => {
			const target = e.target as HTMLElement | null;
			if (
				e.ctrlKey ||
				e.metaKey ||
				e.altKey ||
				target?.closest("input, textarea, select, [contenteditable=true]")
			) {
				return;
			}
			if (e.key === "ArrowLeft") stepRef.current(-1);
			else if (e.key === "ArrowRight") stepRef.current(1);
			else return;
			e.preventDefault();
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [open]);

	const stripRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const strip = stripRef.current;
		const thumb = strip?.children[index];
		if (!strip || !thumb) return;
		const s = strip.getBoundingClientRect();
		const t = thumb.getBoundingClientRect();
		if (t.left < s.left) strip.scrollLeft -= s.left - t.left;
		else if (t.right > s.right) strip.scrollLeft += t.right - s.right;
	}, [index]);

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				// minmax(0,…) lets a long title truncate instead of widening the dialog.
				className="max-h-dvh grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-5xl"
				onCloseAutoFocus={(e) => {
					const opener = openerRef.current;
					openerRef.current = null;
					if (opener?.isConnected) {
						e.preventDefault();
						opener.focus();
					}
				}}
			>
				<DialogHeader>
					<DialogTitle className="truncate pr-6">{itemName}</DialogTitle>
					<DialogDescription>
						{count > 1 ? `Image ${index + 1} of ${count}` : "Item image"}
					</DialogDescription>
				</DialogHeader>

				{/* Leaves room for the header and thumbnail strip on a landscape phone. */}
				<div className="relative flex h-[max(10rem,min(65vh,calc(100dvh-14rem)))] items-center justify-center overflow-hidden rounded-md bg-muted">
					{isLoading ? (
						<Spinner className="size-8" />
					) : current ? (
						<ZoomableImage
							key={current.id}
							src={current.url}
							placeholderSrc={current.thumbnailUrl}
							width={current.width ?? FALLBACK_DIMENSION}
							height={current.height ?? FALLBACK_DIMENSION}
							alt={
								count > 1 ? `${itemName} (${index + 1} of ${count})` : itemName
							}
							className="size-full"
							onSwipe={count > 1 ? (delta) => step(delta, delta) : undefined}
							enterDelta={swiped}
						/>
					) : (
						<div className="flex flex-col items-center gap-2 text-muted-foreground">
							<ImageOffIcon className="size-8" />
							<span className="text-sm">No images</span>
						</div>
					)}
					{count > 1 && (
						<>
							<Button
								variant="secondary"
								size="icon"
								className="absolute top-1/2 left-2 z-10 -translate-y-1/2"
								onClick={() => step(-1)}
								aria-label="Previous image"
							>
								<ChevronLeftIcon className="size-5" />
							</Button>
							<Button
								variant="secondary"
								size="icon"
								className="absolute top-1/2 right-2 z-10 -translate-y-1/2"
								onClick={() => step(1)}
								aria-label="Next image"
							>
								<ChevronRightIcon className="size-5" />
							</Button>
						</>
					)}
				</div>

				{count > 1 && (
					<div ref={stripRef} className="flex gap-2 overflow-x-auto pb-1">
						{images?.map((image, i) => (
							<button
								key={image.id}
								type="button"
								onClick={() => setShown({ index: i })}
								aria-label={`Show image ${i + 1}`}
								aria-current={i === index}
								className={cn(
									"size-16 shrink-0 overflow-hidden rounded-md border-2 bg-muted",
									i === index ? "border-primary" : "border-transparent",
								)}
							>
								<img
									src={image.thumbnailUrl}
									alt=""
									className="size-full object-contain"
									loading="lazy"
								/>
							</button>
						))}
					</div>
				)}
			</DialogContent>
		</Dialog>
	);
}
