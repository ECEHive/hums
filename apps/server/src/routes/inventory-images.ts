import { getLogger } from "@ecehive/logger";
import {
	appRouter,
	createCallerFactory,
	createContext,
} from "@ecehive/trpc/server";
import multipart, { type MultipartFile } from "@fastify/multipart";
import { TRPCError } from "@trpc/server";
import type { CreateFastifyContextOptions } from "@trpc/server/adapters/fastify";
import { getHTTPStatusCodeFromError } from "@trpc/server/http";
import type { FastifyPluginAsync, FastifyReply } from "fastify";

const logger = getLogger("server:inventory-images");

// Decimal 10 MB leaves room for multipart overhead under nginx's existing
// client_max_body_size 10M (MiB). Images are re-encoded, so the stored size is
// unrelated to this limit.
const MAX_UPLOAD_BYTES = 10_000_000;

const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const createCaller = createCallerFactory(appRouter);

/**
 * Multipart upload endpoint for item images. tRPC's Fastify adapter can't
 * receive multipart bodies, so this route parses the upload and hands it to
 * the inventory.images.attach procedure, which keeps permission checks and
 * auditing in one place.
 */
export const inventoryImagesRoute: FastifyPluginAsync = async (fastify) => {
	// Registered in this scope only; @fastify/multipart's default fileSize is 1 MB.
	await fastify.register(multipart, {
		limits: {
			fileSize: MAX_UPLOAD_BYTES,
			files: 1,
			fields: 0,
			parts: 1,
		},
	});

	fastify.post<{ Params: { itemId: string } }>(
		"/items/:itemId/images",
		async (request, reply) => {
			// createContext only reads req/res.
			const ctx = await createContext({
				req: request,
				res: reply,
			} as CreateFastifyContextOptions);
			const caller = createCaller(ctx);
			// Before touching the body, so unauthorized callers can't make us buffer it.
			try {
				await caller.inventory.images.canUpload();
			} catch (error) {
				return sendTRPCError(reply, error);
			}
			if (!UUID_PATTERN.test(request.params.itemId)) {
				return reply.code(404).send({ error: "Item not found" });
			}
			if (!request.isMultipart()) {
				return reply
					.code(415)
					.send({ error: "Expected a multipart/form-data upload" });
			}

			let part: MultipartFile | undefined;
			let data: Buffer;
			try {
				part = await request.file();
				if (!part) {
					return reply.code(400).send({ error: "No file uploaded" });
				}
				data = await part.toBuffer();
			} catch (error) {
				if (error instanceof fastify.multipartErrors.RequestFileTooLargeError) {
					return reply.code(413).send({
						error: `File is too large (max ${MAX_UPLOAD_BYTES / 1_000_000} MB)`,
					});
				}
				if (
					error instanceof fastify.multipartErrors.FilesLimitError ||
					error instanceof fastify.multipartErrors.FieldsLimitError ||
					error instanceof fastify.multipartErrors.PartsLimitError
				) {
					return reply
						.code(400)
						.send({ error: "Send a single file field per request" });
				}
				// Anything else here is a malformed body (missing boundary, truncated stream).
				logger.debug("Rejected malformed multipart upload", {
					error: error instanceof Error ? error.message : String(error),
				});
				return reply.code(400).send({ error: "Malformed upload" });
			}

			// Buffer is a valid BlobPart at runtime; the cast avoids a copy.
			const file = new File(
				[data as unknown as BlobPart],
				part.filename || "upload",
				{
					type: part.mimetype,
				},
			);

			try {
				const result = await caller.inventory.images.attach({
					itemId: request.params.itemId,
					file,
				});
				return reply.code(result.duplicate ? 200 : 201).send(result);
			} catch (error) {
				return sendTRPCError(reply, error);
			}
		},
	);
};

function sendTRPCError(reply: FastifyReply, error: unknown) {
	const status =
		error instanceof TRPCError ? getHTTPStatusCodeFromError(error) : 500;
	if (status >= 500) {
		// Don't hand database/storage error text to the client.
		logger.error("Item image upload failed", {
			error: error instanceof Error ? error.message : String(error),
		});
		return reply.code(status).send({ error: "Upload failed on the server" });
	}
	return reply
		.code(status)
		.send({ error: error instanceof Error ? error.message : "Upload failed" });
}
