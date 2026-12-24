import { listItemImages } from "@ecehive/features";
import z from "zod";

export const ZListItemImagesSchema = z.object({
	itemId: z.string().uuid(),
});

export type TListItemImagesSchema = z.infer<typeof ZListItemImagesSchema>;

export async function listItemImagesHandler(options: {
	input: TListItemImagesSchema;
}) {
	return listItemImages(options.input.itemId);
}
