import { prisma } from "@ecehive/prisma";
import {
	STORAGE_BUCKETS,
	Storage,
	type StorageBucket,
	StorageObjectNotFoundError,
} from "../storage";

export class FileNotFoundError extends Error {
	constructor() {
		super("File not found");
		this.name = "FileNotFoundError";
	}
}

export type ServedFile = {
	mimeType: string;
	size: number;
	sha256: string;
	isPublic: boolean;
	/** Opens the object; throws FileNotFoundError if it's gone from storage. */
	open: () => Promise<ReadableStream<Uint8Array>>;
};

const bucketByName = new Map<string, StorageBucket>(
	(Object.keys(STORAGE_BUCKETS) as StorageBucket[]).map((key) => [
		STORAGE_BUCKETS[key].bucket,
		key,
	]),
);

const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Looks up a file for anonymous download. Private files are reported as
 * missing until there is a way to authorize them (bearer tokens don't ride
 * along on <img src>).
 */
export async function getPublicFile(fileId: string): Promise<ServedFile> {
	if (!UUID_PATTERN.test(fileId)) throw new FileNotFoundError();

	const file = await prisma.file.findUnique({ where: { id: fileId } });
	if (!file || !file.isPublic) throw new FileNotFoundError();

	const bucket = bucketByName.get(file.bucket);
	if (!bucket) throw new FileNotFoundError();

	return {
		mimeType: file.mimeType,
		size: file.size,
		sha256: file.sha256,
		isPublic: file.isPublic,
		open: async () => {
			try {
				return await Storage.stream(bucket, file.id);
			} catch (error) {
				if (error instanceof StorageObjectNotFoundError) {
					throw new FileNotFoundError();
				}
				throw error;
			}
		},
	};
}
