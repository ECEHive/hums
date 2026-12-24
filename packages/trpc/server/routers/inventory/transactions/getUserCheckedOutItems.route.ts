import { fileUrl } from "@ecehive/features";
import { prisma } from "@ecehive/prisma";
import z from "zod";
import type { TInventoryProtectedProcedureContext } from "../../../trpc";

export const ZGetUserCheckedOutItemsSchema = z.object({
	userId: z.number().int(),
});

export type TGetUserCheckedOutItemsSchema = z.infer<
	typeof ZGetUserCheckedOutItemsSchema
>;

export type TGetUserCheckedOutItemsOptions = {
	ctx: TInventoryProtectedProcedureContext;
	input: TGetUserCheckedOutItemsSchema;
};

type CheckedOutItemRow = {
	id: string;
	name: string;
	sku: string;
	quantity: number;
	itemType: "multiple" | "single";
	fileId: string | null;
	thumbnailFileId: string | null;
};

/**
 * Gets the checked out items for a user.
 */
export async function getUserCheckedOutItemsHandler(
	options: TGetUserCheckedOutItemsOptions,
) {
	const { userId } = options.input;

	// Use aggregate query to efficiently check if any (non-consumable) item has
	// negative balance.
	//
	// This lets the DB do the work instead of loading all transactions into
	// memory.
	const rows = await prisma.$queryRaw<CheckedOutItemRow[]>`
			SELECT it."itemId" AS id, i."name", i."sku", SUM(it.quantity) as quantity, i."itemType",
				img."fileId", img."thumbnailFileId"
			FROM "InventoryTransaction" it
			INNER JOIN "Item" i ON it."itemId" = i.id
			LEFT JOIN LATERAL (
				SELECT "fileId", "thumbnailFileId" FROM "ItemImage"
				WHERE "itemId" = i.id
				ORDER BY "position"
				LIMIT 1
			) img ON true
			WHERE it."userId" = ${userId}
			AND i."itemType" <> 'consumable'
			GROUP BY it."itemId", i."name", i."sku", i."itemType", img."fileId", img."thumbnailFileId"
			HAVING SUM(it.quantity) < 0
	`;

	return {
		checkedOutItems: rows.map(({ fileId, thumbnailFileId, ...item }) => ({
			...item,
			imageUrl: fileId ? fileUrl(fileId) : null,
			thumbnailUrl: thumbnailFileId ? fileUrl(thumbnailFileId) : null,
		})),
	};
}
