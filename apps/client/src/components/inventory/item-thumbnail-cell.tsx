import { useState } from "react";
import { ItemGalleryDialog } from "./item-gallery-dialog";
import type { ItemRow } from "./types";

export function ItemThumbnailCell({ item }: { item: ItemRow }) {
	const [open, setOpen] = useState(false);

	if (!item.thumbnailUrl) {
		return <div className="size-7 rounded bg-muted/60" aria-hidden />;
	}

	return (
		<>
			<button
				type="button"
				onClick={() => setOpen(true)}
				className="block size-7 overflow-hidden rounded bg-muted ring-offset-background hover:ring-2 hover:ring-ring focus-visible:ring-2 focus-visible:ring-ring"
				aria-label={`View images of ${item.name}`}
			>
				<img
					src={item.thumbnailUrl}
					alt=""
					className="size-full object-contain"
					loading="lazy"
					decoding="async"
				/>
			</button>
			{open && (
				<ItemGalleryDialog
					itemId={item.id}
					itemName={item.name}
					open={open}
					onOpenChange={setOpen}
				/>
			)}
		</>
	);
}
