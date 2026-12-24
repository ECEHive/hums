import { fileUrl } from "@ecehive/features";
import { prisma } from "@ecehive/prisma";
import { TRPCError } from "@trpc/server";
import z from "zod";
import type { Context } from "../../../context";

export const ZGetBySkuItemSchema = z.object({
	sku: z.string(),
});

export type TGetBySkuItemSchema = z.infer<typeof ZGetBySkuItemSchema>;
export type TGetBySkuItemOptions = {
	ctx?: Context;
	input: TGetBySkuItemSchema;
};

export async function getBySkuItemHandler(options: TGetBySkuItemOptions) {
	const { sku } = options.input;
	const found = await prisma.item.findUnique({
		where: { sku },
		include: {
			snapshot: true,
			approvalRoles: {
				select: { id: true, name: true },
			},
			images: {
				take: 1,
				orderBy: { position: "asc" },
				select: { fileId: true, thumbnailFileId: true },
			},
			_count: {
				select: {
					transactions: true,
				},
			},
		},
	});

	if (!found) {
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "Item not found",
		});
	}

	const { images, ...rest } = found;
	const item = {
		...rest,
		imageUrl: images[0] ? fileUrl(images[0].fileId) : null,
		thumbnailUrl: images[0] ? fileUrl(images[0].thumbnailFileId) : null,
	};

	// For single items, include whether the item is currently checked out
	if (item.itemType === "single") {
		const balanceResult = await prisma.$queryRaw<
			Array<{ netQuantity: bigint }>
		>`
			SELECT COALESCE(SUM(quantity), 0)::bigint as "netQuantity"
			FROM "InventoryTransaction"
			WHERE "itemId" = ${item.id}
		`;
		const netQuantity = Number(balanceResult[0]?.netQuantity ?? 0);
		return { ...item, isCheckedOut: netQuantity < 0 };
	}

	return { ...item, isCheckedOut: false };
}
