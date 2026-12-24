import { prisma } from "@ecehive/prisma";
import {
	STORAGE_BUCKETS,
	Storage,
	type StorageBucket,
	StorageNotConfiguredError,
} from "../storage";

// Uploads write the object before the database row, so anything younger than
// this may belong to an upload that is still in flight.
const DEFAULT_GRACE_MS = 60 * 60 * 1000;
const LOOKUP_CHUNK = 500;

export type SweepResult = {
	bucket: string;
	orphanObjectsDeleted: number;
	orphanRowsDeleted: number;
	failedDeletes?: number;
	skipped?: string;
};

async function sweepBucket(
	bucket: StorageBucket,
	cutoff: Date,
): Promise<SweepResult> {
	const bucketName = STORAGE_BUCKETS[bucket].bucket;
	const result: SweepResult = {
		bucket: bucketName,
		orphanObjectsDeleted: 0,
		orphanRowsDeleted: 0,
	};

	// One failed delete shouldn't stop the sweep; the next run retries it.
	const tryDelete = async (key: string) => {
		try {
			await Storage.delete(bucket, key);
			return true;
		} catch {
			result.failedDeletes = (result.failedDeletes ?? 0) + 1;
			return false;
		}
	};

	// File rows that lost their owner (e.g. an item removed without going
	// through deleteItemWithImages).
	if (bucket === "inventory") {
		const unowned = await prisma.file.findMany({
			where: {
				bucket: bucketName,
				createdAt: { lt: cutoff },
				itemImage: null,
				itemThumb: null,
			},
			select: { id: true },
		});
		if (unowned.length > 0) {
			await prisma.file.deleteMany({
				where: { id: { in: unowned.map((file) => file.id) } },
			});
			for (const { id } of unowned) {
				await tryDelete(id);
			}
			result.orphanRowsDeleted = unowned.length;
		}
	}

	// Objects with no File row.
	let candidates: string[] = [];
	const flush = async () => {
		if (candidates.length === 0) return;
		const known = await prisma.file.findMany({
			where: { id: { in: candidates }, bucket: bucketName },
			select: { id: true },
		});
		const knownIds = new Set(known.map((file) => file.id));
		for (const key of candidates) {
			if (!knownIds.has(key) && (await tryDelete(key))) {
				result.orphanObjectsDeleted++;
			}
		}
		candidates = [];
	};

	for await (const object of Storage.list(bucket)) {
		// Without a timestamp we can't tell it isn't an upload in flight.
		if (!object.lastModified || object.lastModified >= cutoff) continue;
		candidates.push(object.key);
		if (candidates.length >= LOOKUP_CHUNK) await flush();
	}
	await flush();

	return result;
}

/**
 * Deletes stored objects without a File row and File rows without an owner,
 * leaving anything newer than the grace period alone.
 */
export async function sweepOrphanedFiles(
	options: { graceMs?: number; now?: Date } = {},
): Promise<SweepResult[]> {
	const cutoff = new Date(
		(options.now ?? new Date()).getTime() -
			(options.graceMs ?? DEFAULT_GRACE_MS),
	);
	const results: SweepResult[] = [];
	for (const bucket of Object.keys(STORAGE_BUCKETS) as StorageBucket[]) {
		try {
			results.push(await sweepBucket(bucket, cutoff));
		} catch (error) {
			if (error instanceof StorageNotConfiguredError) {
				results.push({
					bucket: STORAGE_BUCKETS[bucket].bucket,
					orphanObjectsDeleted: 0,
					orphanRowsDeleted: 0,
					skipped: "storage not configured",
				});
				continue;
			}
			throw error;
		}
	}
	return results;
}
