import { X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

// A double tap on the thumbnail would otherwise close the overlay it just opened.
const IGNORE_CLOSE_MS = 400;

interface ItemThumbnailProps {
	name: string;
	thumbnailUrl?: string | null;
	imageUrl?: string | null;
}

export function ItemThumbnail({
	name,
	thumbnailUrl,
	imageUrl,
}: ItemThumbnailProps) {
	const [open, setOpen] = useState(false);
	const [fullLoaded, setFullLoaded] = useState(false);
	const openedAt = useRef(0);

	const show = (e: React.MouseEvent<HTMLButtonElement>) => {
		// Otherwise the Enter that ends a scan would press this button again.
		e.currentTarget.blur();
		openedAt.current = Date.now();
		setFullLoaded(false);
		setOpen(true);
	};
	const close = () => {
		if (Date.now() - openedAt.current >= IGNORE_CLOSE_MS) setOpen(false);
	};

	useEffect(() => {
		if (!open) return;
		// Any typed key closes too: the transaction view sends it to the SKU field,
		// so a scan made while the image is open lands where it can be seen.
		const onKeyDown = (e: KeyboardEvent) => {
			if (
				e.key === "Escape" ||
				(e.key.length === 1 && !e.ctrlKey && !e.metaKey)
			)
				setOpen(false);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [open]);

	if (!thumbnailUrl) {
		return (
			<div className="size-16 shrink-0 rounded-md bg-muted/60" aria-hidden />
		);
	}

	return (
		<>
			<button
				type="button"
				onClick={show}
				className="size-16 shrink-0 overflow-hidden rounded-md bg-muted"
				aria-label={`View image of ${name}`}
			>
				<img
					src={thumbnailUrl}
					alt=""
					className="size-full object-contain"
					decoding="async"
				/>
			</button>
			{/* Portaled because the transaction view's transforms would trap a fixed overlay. */}
			{createPortal(
				<AnimatePresence>
					{open && (
						<motion.div
							className="fixed inset-0 z-[70] flex flex-col items-center justify-center gap-4 bg-black/90 p-8"
							initial={{ opacity: 0 }}
							animate={{ opacity: 1 }}
							exit={{ opacity: 0 }}
							transition={{ duration: 0.2 }}
							onClick={close}
						>
							<button
								type="button"
								onClick={() => setOpen(false)}
								className="absolute top-6 right-6 z-10 rounded-full bg-background/80 p-2"
								aria-label="Close"
							>
								<X className="h-6 w-6" />
							</button>
							{/* The thumbnail stays underneath while the full image loads, or if it fails. */}
							<div className="relative min-h-0 w-full flex-1">
								<img
									src={thumbnailUrl}
									alt={name}
									className={cn(
										"absolute inset-0 size-full object-contain",
										fullLoaded && "opacity-0",
									)}
								/>
								{imageUrl && (
									<img
										src={imageUrl}
										alt=""
										className="absolute inset-0 size-full object-contain"
										decoding="async"
										onLoad={() => setFullLoaded(true)}
										onError={(e) => {
											e.currentTarget.style.display = "none";
										}}
									/>
								)}
							</div>
							<p className="max-w-full break-words text-center font-mono text-2xl font-semibold text-white">
								{name}
							</p>
						</motion.div>
					)}
				</AnimatePresence>,
				document.body,
			)}
		</>
	);
}
