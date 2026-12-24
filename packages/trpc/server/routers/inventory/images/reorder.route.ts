import { MAX_IMAGES_PER_ITEM, reorderItemImages } from "@ecehive/features";
import z from "zod";
import type { TPermissionProtectedProcedureContext } from "../../../trpc";
import { toImageTRPCError } from "./errors";

export const ZReorderItemImagesSchema = z.object({
	itemId: z.string().uuid(),
	imageIds: z.array(z.string().uuid()).max(MAX_IMAGES_PER_ITEM),
});

export type TReorderItemImagesSchema = z.infer<typeof ZReorderItemImagesSchema>;

export async function reorderItemImagesHandler(options: {
	ctx: TPermissionProtectedProcedureContext;
	input: TReorderItemImagesSchema;
}) {
	try {
		return await reorderItemImages(options.input);
	} catch (error) {
		throw toImageTRPCError(error);
	}
}
