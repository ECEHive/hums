import { attachItemImage } from "@ecehive/features";
import z from "zod";
import type { TPermissionProtectedProcedureContext } from "../../../trpc";
import { toImageTRPCError } from "./errors";

// Called through createCaller by the multipart route in apps/server; tRPC's
// HTTP adapter can't receive multipart bodies under Fastify.
// The upload must stay a File: the audit middleware JSON-serializes input, and
// a File serializes to {} where a Buffer would log every byte.
export const ZAttachItemImageSchema = z.object({
	itemId: z.string().uuid(),
	file: z.instanceof(File),
});

export type TAttachItemImageSchema = z.infer<typeof ZAttachItemImageSchema>;

export async function attachItemImageHandler(options: {
	ctx: TPermissionProtectedProcedureContext;
	input: TAttachItemImageSchema;
}) {
	const { itemId, file } = options.input;
	try {
		return await attachItemImage({
			itemId,
			data: new Uint8Array(await file.arrayBuffer()),
			uploadedById: options.ctx.user.id,
		});
	} catch (error) {
		throw toImageTRPCError(error);
	}
}
