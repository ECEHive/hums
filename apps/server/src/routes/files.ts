import {
	FileNotFoundError,
	getPublicFile,
	StorageNotConfiguredError,
} from "@ecehive/features";
import { getLogger } from "@ecehive/logger";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";

type FileRequest = FastifyRequest<{ Params: { fileId: string } }>;

const logger = getLogger("server:files");

// Uploads are served from the app's own origin, so anything a browser might
// render must not be able to run script with the viewer's session. Images are
// re-encoded on upload; these headers cover everything else.
function setFileSecurityHeaders(reply: FastifyReply) {
	reply
		.header("X-Content-Type-Options", "nosniff")
		.header("Content-Security-Policy", "default-src 'none'; sandbox")
		.header("Cross-Origin-Resource-Policy", "same-origin");
}

function matchesEtag(header: string | undefined, etag: string): boolean {
	if (!header) return false;
	if (header.trim() === "*") return true;
	return header
		.split(",")
		.map((tag) => tag.trim().replace(/^W\//, ""))
		.includes(etag);
}

async function sendFile(request: FileRequest, reply: FastifyReply) {
	setFileSecurityHeaders(reply);
	try {
		const file = await getPublicFile(request.params.fileId);
		const etag = `"${file.sha256}"`;
		const notModified = matchesEtag(request.headers["if-none-match"], etag);
		// 304 and HEAD are answered from the row. Opening before any success
		// headers are set lets a missing object still become a plain 404.
		const body =
			notModified || request.method === "HEAD" ? null : await file.open();

		// File ids are never reused for different content. Private files must
		// never land in a shared cache.
		if (file.isPublic) {
			reply.header("Cache-Control", "public, max-age=31536000, immutable");
		} else {
			reply.header("Cache-Control", "private, no-store");
		}
		reply
			.header("ETag", etag)
			.header(
				"Content-Disposition",
				file.mimeType.startsWith("image/") ? "inline" : "attachment",
			);

		if (notModified) return reply.code(304).send();

		reply.type(file.mimeType).header("Content-Length", file.size);
		return body ? reply.send(body) : reply.send();
	} catch (error) {
		reply.header("Cache-Control", "no-store");
		if (error instanceof FileNotFoundError) {
			return reply.code(404).send({ error: "File not found" });
		}
		if (error instanceof StorageNotConfiguredError) {
			logger.error(error.message);
			return reply.code(503).send({ error: "File storage is not configured" });
		}
		logger.error("Failed to serve file", {
			fileId: request.params.fileId,
			error: error instanceof Error ? error.message : String(error),
		});
		return reply.code(500).send({ error: "Could not load file" });
	}
}

export const filesRoute: FastifyPluginAsync = async (fastify) => {
	// Explicit HEAD (before GET): the automatic one zeroes Content-Length when
	// the handler skips the body.
	fastify.head<{ Params: { fileId: string } }>("/:fileId", sendFile);
	fastify.get<{ Params: { fileId: string } }>("/:fileId", sendFile);
};
