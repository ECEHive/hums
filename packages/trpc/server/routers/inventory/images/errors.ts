import {
	ImageProcessingBusyError,
	InvalidImageError,
	InvalidImageOrderError,
	ItemImageLimitError,
	ItemImageNotFoundError,
	ItemNotFoundError,
	StorageNotConfiguredError,
} from "@ecehive/features";
import { TRPCError } from "@trpc/server";

export function toImageTRPCError(error: unknown): unknown {
	if (error instanceof ItemNotFoundError) {
		return new TRPCError({ code: "NOT_FOUND", message: error.message });
	}
	if (error instanceof ItemImageNotFoundError) {
		return new TRPCError({ code: "NOT_FOUND", message: error.message });
	}
	if (error instanceof ItemImageLimitError) {
		return new TRPCError({ code: "CONFLICT", message: error.message });
	}
	if (
		error instanceof InvalidImageError ||
		error instanceof InvalidImageOrderError
	) {
		return new TRPCError({ code: "BAD_REQUEST", message: error.message });
	}
	if (error instanceof ImageProcessingBusyError) {
		return new TRPCError({ code: "TOO_MANY_REQUESTS", message: error.message });
	}
	if (error instanceof StorageNotConfiguredError) {
		return new TRPCError({
			code: "PRECONDITION_FAILED",
			message: error.message,
		});
	}
	return error;
}
