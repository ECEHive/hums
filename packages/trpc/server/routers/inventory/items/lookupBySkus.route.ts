import { Prisma, prisma } from "@ecehive/prisma";
import z from "zod";

export const ZLookupBySkusSchema = z.object({
	skus: z.array(z.string().min(1).max(100)).max(5000),
});

export type TLookupBySkusSchema = z.infer<typeof ZLookupBySkusSchema>;

/**
 * Case-insensitive SKU lookup for matching bulk-import file names to items.
 */
export async function lookupBySkusHandler(options: {
	input: TLookupBySkusSchema;
}) {
	const lowered = Array.from(
		new Set(options.input.skus.map((sku) => sku.toLowerCase())),
	);
	if (lowered.length === 0) return [];

	const rows = await prisma.$queryRaw<
		{ id: string; sku: string; name: string; imageCount: bigint }[]
	>(Prisma.sql`
		SELECT i."id", i."sku", i."name",
			(SELECT COUNT(*) FROM "ItemImage" im WHERE im."itemId" = i."id") AS "imageCount"
		FROM "Item" i
		WHERE lower(i."sku") = ANY(${lowered})
	`);

	return rows.map((row) => ({
		id: row.id,
		sku: row.sku,
		name: row.name,
		imageCount: Number(row.imageCount),
	}));
}
