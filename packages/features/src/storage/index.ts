import { S3Client } from "bun";
import { ConfigService } from "../config";

export const STORAGE_BUCKETS = {
	inventory: {
		bucket: "inventory-images",
		accessKeyIdKey: "storage.inventory.accessKeyId",
		secretAccessKeyKey: "storage.inventory.secretAccessKey",
	},
} as const;

export type StorageBucket = keyof typeof STORAGE_BUCKETS;

export class StorageNotConfiguredError extends Error {
	constructor(bucket: StorageBucket) {
		super(
			`File storage is not configured: set the access key and secret for "${STORAGE_BUCKETS[bucket].bucket}" in Configuration > File Storage`,
		);
		this.name = "StorageNotConfiguredError";
	}
}

export class StorageObjectNotFoundError extends Error {
	constructor(bucket: StorageBucket, key: string) {
		super(`Object "${key}" not found in "${STORAGE_BUCKETS[bucket].bucket}"`);
		this.name = "StorageObjectNotFoundError";
	}
}

export type StorageObjectSummary = {
	key: string;
	size: number;
	lastModified: Date | null;
};

const clients = new Map<
	StorageBucket,
	{ signature: string; client: S3Client }
>();

// Config is read on every call so a key pasted into the admin UI applies to the
// next request without a restart.
async function getClient(bucket: StorageBucket): Promise<S3Client> {
	const def = STORAGE_BUCKETS[bucket];
	const config = await ConfigService.getMany([
		"storage.endpoint",
		"storage.region",
		def.accessKeyIdKey,
		def.secretAccessKeyKey,
	]);
	const read = (key: keyof typeof config) => String(config[key] ?? "").trim();
	const endpoint = read("storage.endpoint");
	const region = read("storage.region");
	const accessKeyId = read(def.accessKeyIdKey);
	const secretAccessKey = read(def.secretAccessKeyKey);

	if (!endpoint || !region || !accessKeyId || !secretAccessKey) {
		throw new StorageNotConfiguredError(bucket);
	}

	const signature = JSON.stringify([
		endpoint,
		region,
		accessKeyId,
		secretAccessKey,
	]);
	const cached = clients.get(bucket);
	if (cached?.signature === signature) {
		return cached.client;
	}

	// Garage only accepts path-style requests and its own region name.
	const client = new S3Client({
		endpoint,
		region,
		accessKeyId,
		secretAccessKey,
		bucket: def.bucket,
		virtualHostedStyle: false,
	});
	clients.set(bucket, { signature, client });
	return client;
}

function isNotFound(error: unknown): boolean {
	const code = (error as { code?: unknown })?.code;
	return code === "NoSuchKey" || code === "NotFound";
}

async function put(
	bucket: StorageBucket,
	key: string,
	body: Uint8Array | Blob,
	contentType: string,
): Promise<void> {
	const client = await getClient(bucket);
	await client.write(key, body, { type: contentType });
}

async function stream(
	bucket: StorageBucket,
	key: string,
): Promise<ReadableStream<Uint8Array>> {
	const client = await getClient(bucket);
	const reader = client.file(key).stream().getReader();
	// Pull the first chunk up front so a missing object surfaces here, before
	// the caller has sent a 200.
	const first = await reader.read().catch((error: unknown) => {
		if (isNotFound(error)) {
			throw new StorageObjectNotFoundError(bucket, key);
		}
		throw error;
	});
	return new ReadableStream<Uint8Array>({
		start(controller) {
			if (first.done) controller.close();
			else controller.enqueue(first.value);
		},
		async pull(controller) {
			const { done, value } = await reader.read();
			if (done) controller.close();
			else controller.enqueue(value);
		},
		cancel(reason) {
			return reader.cancel(reason);
		},
	});
}

async function remove(bucket: StorageBucket, key: string): Promise<void> {
	const client = await getClient(bucket);
	try {
		await client.delete(key);
	} catch (error) {
		if (!isNotFound(error)) {
			throw error;
		}
	}
}

async function* list(
	bucket: StorageBucket,
	prefix?: string,
): AsyncGenerator<StorageObjectSummary> {
	const client = await getClient(bucket);
	let continuationToken: string | undefined;
	do {
		const page = await client.list({
			prefix,
			continuationToken,
			maxKeys: 1000,
		});
		for (const object of page.contents ?? []) {
			yield {
				key: object.key,
				size: object.size ?? 0,
				lastModified: object.lastModified
					? new Date(object.lastModified)
					: null,
			};
		}
		continuationToken = page.isTruncated
			? page.nextContinuationToken
			: undefined;
	} while (continuationToken);
}

export const Storage = {
	put,
	stream,
	delete: remove,
	list,
};
