import { deleteItemWithImages, ItemNotFoundError } from "@ecehive/features";
import { TRPCError } from "@trpc/server";
import z from "zod";
import type { TPermissionProtectedProcedureContext } from "../../../trpc";

export const ZDeleteItemSchema = z.object({
	id: z.string().uuid(),
});

export type TDeleteItemSchema = z.infer<typeof ZDeleteItemSchema>;

export type TDeleteItemOptions = {
	ctx: TPermissionProtectedProcedureContext;
	input: TDeleteItemSchema;
};

export async function deleteItemHandler(options: TDeleteItemOptions) {
	try {
		await deleteItemWithImages(options.input.id);
		return { success: true };
	} catch (error) {
		if (error instanceof ItemNotFoundError) {
			throw new TRPCError({
				code: "NOT_FOUND",
				message: "Item not found",
			});
		}
		throw error;
	}
}
