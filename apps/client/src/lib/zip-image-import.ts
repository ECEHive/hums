import { Unzip, UnzipInflate } from "fflate";
import {
	hasAcceptedImageExtension,
	MAX_IMAGES_PER_ITEM,
	MAX_UPLOAD_BYTES,
} from "./inventory-images";

// Matches the server's SKU length limit and lookup batch size.
const MAX_SKU_LENGTH = 100;
const LOOKUP_BATCH = 5000;
// fflate decodes stored (0) and deflate (8) entries only.
const SUPPORTED_COMPRESSION = new Set([0, 8]);

export type ZipEntryInfo = {
	/** Path exactly as stored in the zip; used to find the entry again */
	path: string;
	/** Uncompressed size when the zip header records it */
	size?: number;
	compression: number;
};

export type ZipImageEntry = {
	path: string;
	fileName: string;
	/** SKU candidates in priority order: the whole stem, then the stem without a _N suffix */
	candidates: { sku: string; order: number }[];
};

export type SkuMatch = {
	id: string;
	sku: string;
	name: string;
	imageCount: number;
};

export type PlannedImage = ZipImageEntry & { order: number };

export type PlannedItem = {
	item: SkuMatch;
	images: PlannedImage[];
	/** Images that would push the item past the per-item limit */
	overLimit: PlannedImage[];
};

export type SkippedFile = { path: string; reason: string };

export type ImportPlan = {
	items: PlannedItem[];
	unmatched: ZipImageEntry[];
	skipped: SkippedFile[];
};

const SUFFIX_PATTERN = /^(.+)_(\d+)$/;

function displayPath(path: string): string {
	return path.replaceAll("\\", "/");
}

/** Parses a zip path, or returns null for folders, metadata and non-images. */
export function parseZipEntryPath(path: string): ZipImageEntry | null {
	// Windows tools (PowerShell 5 Compress-Archive) store backslash separators.
	const normalized = displayPath(path);
	if (normalized.endsWith("/")) return null;
	const segments = normalized.split("/");
	const fileName = segments[segments.length - 1] ?? "";
	// macOS resource forks and hidden files
	if (segments.includes("__MACOSX") || fileName.startsWith(".")) return null;
	if (!hasAcceptedImageExtension(fileName)) return null;

	const stem = fileName.slice(0, fileName.lastIndexOf(".")).trim();
	if (!stem) return null;

	const candidates: ZipImageEntry["candidates"] = [];
	if (stem.length <= MAX_SKU_LENGTH) candidates.push({ sku: stem, order: 1 });
	const suffix = SUFFIX_PATTERN.exec(stem);
	if (suffix && suffix[1].length <= MAX_SKU_LENGTH) {
		candidates.push({ sku: suffix[1], order: Number(suffix[2]) });
	}
	return { path, fileName, candidates };
}

/** Sorts zip entries into importable images and files skipped up front. */
export function classifyZipEntries(infos: ZipEntryInfo[]): {
	entries: ZipImageEntry[];
	skipped: SkippedFile[];
} {
	const entries: ZipImageEntry[] = [];
	const skipped: SkippedFile[] = [];
	const seen = new Set<string>();
	for (const info of infos) {
		const shown = displayPath(info.path);
		if (shown.endsWith("/") || shown.split("/").includes("__MACOSX")) continue;
		const entry = parseZipEntryPath(info.path);
		if (!entry) {
			const name = shown.split("/").pop() ?? "";
			if (!name.startsWith(".")) {
				skipped.push({
					path: shown,
					reason: "not a JPEG, PNG, WebP or HEIC file",
				});
			}
			continue;
		}
		if (seen.has(shown)) {
			skipped.push({ path: shown, reason: "appears twice in the zip" });
			continue;
		}
		seen.add(shown);
		if (!SUPPORTED_COMPRESSION.has(info.compression)) {
			skipped.push({
				path: shown,
				reason:
					"uses a zip compression method this browser can't read; re-zip with standard settings",
			});
			continue;
		}
		if (info.size !== undefined && info.size > MAX_UPLOAD_BYTES) {
			skipped.push({ path: shown, reason: "larger than 10 MB" });
			continue;
		}
		if (entry.candidates.length === 0) {
			skipped.push({
				path: shown,
				reason: "file name is too long to be a SKU",
			});
			continue;
		}
		entries.push(entry);
	}
	return { entries, skipped };
}

export function skusToLookUp(entries: ZipImageEntry[]): string[] {
	return Array.from(
		new Set(entries.flatMap((e) => e.candidates.map((c) => c.sku))),
	);
}

export async function lookUpSkus(
	skus: string[],
	lookup: (batch: string[]) => Promise<SkuMatch[]>,
): Promise<SkuMatch[]> {
	const results: SkuMatch[] = [];
	for (let i = 0; i < skus.length; i += LOOKUP_BATCH) {
		results.push(...(await lookup(skus.slice(i, i + LOOKUP_BATCH))));
	}
	return results;
}

/**
 * Groups entries by matched item, orders them by their _N suffix, and splits
 * off anything over the per-item limit. Matching ignores case unless two items
 * differ only by case, in which case only an exact match counts. Imports
 * append, so existing images count toward the limit.
 */
export function planImport(
	entries: ZipImageEntry[],
	matches: SkuMatch[],
	skipped: SkippedFile[] = [],
): ImportPlan {
	const byLowerSku = new Map<string, SkuMatch[]>();
	for (const match of matches) {
		const key = match.sku.toLowerCase();
		byLowerSku.set(key, [...(byLowerSku.get(key) ?? []), match]);
	}
	const resolve = (sku: string): SkuMatch | "ambiguous" | undefined => {
		const found = byLowerSku.get(sku.toLowerCase());
		if (!found) return undefined;
		if (found.length === 1) return found[0];
		return found.find((m) => m.sku === sku) ?? "ambiguous";
	};

	const grouped = new Map<string, { item: SkuMatch; images: PlannedImage[] }>();
	const unmatched: ZipImageEntry[] = [];
	const extraSkipped: SkippedFile[] = [];

	for (const entry of entries) {
		let hit: { item: SkuMatch; order: number } | undefined;
		let ambiguous = false;
		for (const candidate of entry.candidates) {
			const resolved = resolve(candidate.sku);
			if (resolved === "ambiguous") {
				ambiguous = true;
				continue;
			}
			if (resolved) {
				hit = { item: resolved, order: candidate.order };
				break;
			}
		}
		if (!hit) {
			if (ambiguous) {
				extraSkipped.push({
					path: displayPath(entry.path),
					reason:
						"several items have this SKU in different upper/lower case; match the case exactly",
				});
			} else {
				unmatched.push(entry);
			}
			continue;
		}
		const group = grouped.get(hit.item.id) ?? { item: hit.item, images: [] };
		group.images.push({ ...entry, order: hit.order });
		grouped.set(hit.item.id, group);
	}

	const items = Array.from(grouped.values()).map(({ item, images }) => {
		images.sort(
			(a, b) =>
				a.order - b.order ||
				a.fileName.localeCompare(b.fileName, undefined, { numeric: true }),
		);
		const room = Math.max(0, MAX_IMAGES_PER_ITEM - item.imageCount);
		return {
			item,
			images: images.slice(0, room),
			overLimit: images.slice(room),
		};
	});
	items.sort((a, b) =>
		a.item.sku.localeCompare(b.item.sku, undefined, { numeric: true }),
	);

	return { items, unmatched, skipped: [...skipped, ...extraSkipped] };
}

async function pumpZip(
	zip: Blob,
	unzip: Unzip,
	afterChunk?: () => Promise<void>,
	signal?: AbortSignal,
) {
	const reader = zip.stream().getReader();
	try {
		for (;;) {
			if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
			const { done, value } = await reader.read();
			unzip.push(value ?? new Uint8Array(0), done);
			if (afterChunk) await afterChunk();
			if (done) break;
		}
	} finally {
		reader.releaseLock();
	}
}

/** Lists entries without decompressing anything. */
export async function listZipEntries(zip: Blob): Promise<ZipEntryInfo[]> {
	const infos: ZipEntryInfo[] = [];
	const unzip = new Unzip((file) => {
		infos.push({
			path: file.name,
			// Zips written with data descriptors record 0 or nothing here.
			size: file.originalSize || undefined,
			compression: file.compression,
		});
	});
	unzip.register(UnzipInflate);
	await pumpZip(zip, unzip);
	return infos;
}

export type ExtractedEntry =
	| { path: string; file: File }
	| { path: string; error: string };

/**
 * Streams the zip once, decompressing only the wanted entries, and calls
 * onEntry for each. Reading pauses while onEntry work is pending, so memory
 * stays around one image per concurrent upload.
 */
export async function extractZipEntries(
	zip: Blob,
	wanted: Set<string>,
	onEntry: (entry: ExtractedEntry) => Promise<void>,
	options: { concurrency?: number; signal?: AbortSignal } = {},
): Promise<void> {
	const concurrency = options.concurrency ?? 3;
	const ready: ExtractedEntry[] = [];
	const running = new Set<Promise<void>>();
	const started = new Set<string>();

	const unzip = new Unzip((file) => {
		// Duplicate names: only the first copy is imported.
		if (!wanted.has(file.name) || started.has(file.name)) return;
		started.add(file.name);
		if (!SUPPORTED_COMPRESSION.has(file.compression)) {
			ready.push({ path: file.name, error: "Unsupported zip compression" });
			return;
		}
		const chunks: Uint8Array[] = [];
		let size = 0;
		let tooLarge = false;
		file.ondata = (error, chunk, final) => {
			if (error) {
				ready.push({ path: file.name, error: error.message });
				return;
			}
			if (!tooLarge) {
				size += chunk.length;
				// Guards against zip bombs as well as oversized photos.
				if (size > MAX_UPLOAD_BYTES) {
					tooLarge = true;
					chunks.length = 0;
				} else {
					chunks.push(chunk);
				}
			}
			if (final) {
				const fileName = displayPath(file.name).split("/").pop() ?? file.name;
				ready.push(
					tooLarge
						? { path: file.name, error: "File is larger than 10 MB" }
						: {
								path: file.name,
								file: new File(chunks as BlobPart[], fileName),
							},
				);
			}
		};
		try {
			file.start();
		} catch (error) {
			ready.push({
				path: file.name,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	});
	unzip.register(UnzipInflate);

	const drain = async (all: boolean) => {
		while (ready.length > 0) {
			while (running.size >= concurrency) await Promise.race(running);
			const entry = ready.shift();
			if (!entry) break;
			const task = onEntry(entry).finally(() => running.delete(task));
			running.add(task);
		}
		if (all) await Promise.all(running);
	};

	try {
		await pumpZip(zip, unzip, () => drain(false), options.signal);
		await drain(true);
	} finally {
		// On abort or a corrupt zip, let started uploads settle before returning.
		await Promise.allSettled(running);
	}
}
