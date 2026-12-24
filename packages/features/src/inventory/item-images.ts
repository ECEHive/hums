import { getLogger } from "@ecehive/logger";
import { Prisma, prisma } from "@ecehive/prisma";
import { processImage } from "../images/process-image";
import { STORAGE_BUCKETS, Storage } from "../storage";

const logger = getLogger("inventory:item-images");

export const MAX_IMAGES_PER_ITEM = 10;
const BUCKET = "inventory" as const;

export class ItemNotFoundError extends Error {
	constructor() {
		super("Item not found");
		this.name = "ItemNotFoundError";
	}
}

export class ItemImageNotFoundError extends Error {
	constructor() {
		super("Image not found");
		this.name = "ItemImageNotFoundError";
	}
}

export class ItemImageLimitError extends Error {
	constructor() {
		super(`An item can have at most ${MAX_IMAGES_PER_ITEM} images`);
		this.name = "ItemImageLimitError";
	}
}

export class InvalidImageOrderError extends Error {
	constructor() {
		super("Image order must list every image of the item exactly once");
		this.name = "InvalidImageOrderError";
	}
}

export type ItemImageSummary = {
	id: string;
	fileId: string;
	position: number;
	width: number | null;
	height: number | null;
	size: number;
	url: string;
	thumbnailUrl: string;
};

export function fileUrl(fileId: string): string {
	return `/api/files/${fileId}`;
}

function sha256Hex(data: Uint8Array): string {
	return new Bun.CryptoHasher("sha256").update(data).digest("hex");
}

async function lockItem(tx: Prisma.TransactionClient, itemId: string) {
	const rows = await tx.$queryRaw<{ id: string }[]>(
		Prisma.sql`SELECT "id" FROM "Item" WHERE "id" = ${itemId} FOR UPDATE`,
	);
	if (rows.length === 0) {
		throw new ItemNotFoundError();
	}
}

async function deleteObjectsQuietly(keys: string[]) {
	await Promise.all(
		keys.map(async (key) => {
			try {
				await Storage.delete(BUCKET, key);
			} catch (error) {
				// The orphan sweep removes it later.
				logger.warn("Failed to delete stored object", {
					key,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}),
	);
}

const imageSummarySelect = {
	id: true,
	fileId: true,
	thumbnailFileId: true,
	position: true,
	file: { select: { width: true, height: true, size: true } },
} satisfies Prisma.ItemImageSelect;

function toSummary(
	image: Prisma.ItemImageGetPayload<{ select: typeof imageSummarySelect }>,
): ItemImageSummary {
	return {
		id: image.id,
		fileId: image.fileId,
		position: image.position,
		width: image.file.width,
		height: image.file.height,
		size: image.file.size,
		url: fileUrl(image.fileId),
		thumbnailUrl: fileUrl(image.thumbnailFileId),
	};
}

export async function listItemImages(
	itemId: string,
): Promise<ItemImageSummary[]> {
	const images = await prisma.itemImage.findMany({
		where: { itemId },
		orderBy: { position: "asc" },
		select: imageSummarySelect,
	});
	return images.map(toSummary);
}

export type AttachItemImageResult = {
	image: ItemImageSummary;
	duplicate: boolean;
};

/**
 * Re-encodes an upload and appends it to the item's images. Uploading bytes
 * that re-encode identically to an existing image of the item returns that
 * image with `duplicate: true` instead of storing it twice.
 */
export async function attachItemImage(options: {
	itemId: string;
	data: Uint8Array;
	uploadedById: number | null;
}): Promise<AttachItemImageResult> {
	const { itemId, data, uploadedById } = options;

	// Fail fast before spending CPU on decoding; re-checked under lock below.
	const item = await prisma.item.findUnique({
		where: { id: itemId },
		select: { _count: { select: { images: true } } },
	});
	if (!item) throw new ItemNotFoundError();
	if (item._count.images >= MAX_IMAGES_PER_ITEM) {
		throw new ItemImageLimitError();
	}

	const processed = await processImage(data);
	const sha256 = sha256Hex(processed.full.data);

	const existing = await prisma.itemImage.findFirst({
		where: { itemId, file: { sha256 } },
		select: imageSummarySelect,
	});
	if (existing) {
		return { image: toSummary(existing), duplicate: true };
	}

	const fileId = crypto.randomUUID();
	const thumbnailFileId = crypto.randomUUID();
	const objectKeys = [fileId, thumbnailFileId];
	// allSettled: cleaning up while the other put is still in flight would
	// leave that object behind.
	const puts = await Promise.allSettled([
		Storage.put(BUCKET, fileId, processed.full.data, processed.mimeType),
		Storage.put(
			BUCKET,
			thumbnailFileId,
			processed.thumbnail.data,
			processed.mimeType,
		),
	]);
	const failedPut = puts.find((put) => put.status === "rejected");
	if (failedPut) {
		await deleteObjectsQuietly(objectKeys);
		throw failedPut.reason;
	}

	const fileRow = (
		id: string,
		image: typeof processed.full,
		sha: string,
	): Prisma.FileCreateManyInput => ({
		id,
		bucket: STORAGE_BUCKETS[BUCKET].bucket,
		mimeType: processed.mimeType,
		size: image.data.length,
		width: image.width,
		height: image.height,
		sha256: sha,
		isPublic: true,
		uploadedById,
	});

	let result: AttachItemImageResult;
	try {
		result = await prisma.$transaction(async (tx) => {
			await lockItem(tx, itemId);

			// A concurrent upload of the same picture may have won the race.
			const duplicate = await tx.itemImage.findFirst({
				where: { itemId, file: { sha256 } },
				select: imageSummarySelect,
			});
			if (duplicate) {
				return { image: toSummary(duplicate), duplicate: true };
			}

			const aggregate = await tx.itemImage.aggregate({
				where: { itemId },
				_count: { _all: true },
				_max: { position: true },
			});
			if (aggregate._count._all >= MAX_IMAGES_PER_ITEM) {
				throw new ItemImageLimitError();
			}

			await tx.file.createMany({
				data: [
					fileRow(fileId, processed.full, sha256),
					fileRow(
						thumbnailFileId,
						processed.thumbnail,
						sha256Hex(processed.thumbnail.data),
					),
				],
			});
			const image = await tx.itemImage.create({
				data: {
					itemId,
					fileId,
					thumbnailFileId,
					position: (aggregate._max.position ?? -1) + 1,
				},
				select: imageSummarySelect,
			});
			return { image: toSummary(image), duplicate: false };
		});
	} catch (error) {
		await deleteObjectsQuietly(objectKeys);
		throw error;
	}

	if (result.duplicate) {
		await deleteObjectsQuietly(objectKeys);
	}
	return result;
}

export async function deleteItemImage(options: {
	itemId: string;
	imageId: string;
}): Promise<void> {
	const { itemId, imageId } = options;

	const fileIds = await prisma.$transaction(async (tx) => {
		await lockItem(tx, itemId);

		const image = await tx.itemImage.findFirst({
			where: { id: imageId, itemId },
			select: { fileId: true, thumbnailFileId: true },
		});
		if (!image) throw new ItemImageNotFoundError();

		// Deleting either File cascades to the ItemImage.
		const ids = [image.fileId, image.thumbnailFileId];
		await tx.file.deleteMany({ where: { id: { in: ids } } });

		const remaining = await tx.itemImage.findMany({
			where: { itemId },
			orderBy: { position: "asc" },
			select: { id: true, position: true },
		});
		await Promise.all(
			remaining
				.map((row, index) => ({ ...row, index }))
				.filter((row) => row.position !== row.index)
				.map((row) =>
					tx.itemImage.update({
						where: { id: row.id },
						data: { position: row.index },
					}),
				),
		);

		return ids;
	});

	await deleteObjectsQuietly(fileIds);
}

export async function reorderItemImages(options: {
	itemId: string;
	imageIds: string[];
}): Promise<ItemImageSummary[]> {
	const { itemId, imageIds } = options;

	await prisma.$transaction(async (tx) => {
		await lockItem(tx, itemId);

		const current = await tx.itemImage.findMany({
			where: { itemId },
			select: { id: true },
		});
		const currentIds = new Set(current.map((row) => row.id));
		if (
			imageIds.length !== currentIds.size ||
			new Set(imageIds).size !== imageIds.length ||
			!imageIds.every((id) => currentIds.has(id))
		) {
			throw new InvalidImageOrderError();
		}

		await Promise.all(
			imageIds.map((id, position) =>
				tx.itemImage.update({ where: { id }, data: { position } }),
			),
		);
	});

	return listItemImages(itemId);
}

/**
 * Deletes an item together with its image files. The item row is locked like
 * an upload's, so an upload racing the delete either lands before (and is
 * deleted here) or fails with ItemNotFoundError.
 */
export async function deleteItemWithImages(itemId: string): Promise<void> {
	const fileIds = await prisma.$transaction(async (tx) => {
		await lockItem(tx, itemId);
		const images = await tx.itemImage.findMany({
			where: { itemId },
			select: { fileId: true, thumbnailFileId: true },
		});
		const ids = images.flatMap((image) => [
			image.fileId,
			image.thumbnailFileId,
		]);
		// The ItemImage rows cascade with the item; File rows don't.
		await tx.item.delete({ where: { id: itemId } });
		if (ids.length > 0) {
			await tx.file.deleteMany({ where: { id: { in: ids } } });
		}
		return ids;
	});
	await deleteObjectsQuietly(fileIds);
}
