import { deleteItemImage } from "@ecehive/features";
import z from "zod";
import type { TPermissionProtectedProcedureContext } from "../../../trpc";
import { toImageTRPCError } from "./errors";

export const ZDeleteItemImageSchema = z.object({
	itemId: z.string().uuid(),
	imageId: z.string().uuid(),
});

export type TDeleteItemImageSchema = z.infer<typeof ZDeleteItemImageSchema>;

export async function deleteItemImageHandler(options: {
	ctx: TPermissionProtectedProcedureContext;
	input: TDeleteItemImageSchema;
}) {
	try {
		await deleteItemImage(options.input);
		return { success: true };
	} catch (error) {
		throw toImageTRPCError(error);
	}
}
