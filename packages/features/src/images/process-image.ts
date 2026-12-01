import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp, { type Metadata } from "sharp";

// Native resolution: parts are small in frame, and downscaling makes their
// markings unreadable. The cap only bounds pathological inputs (WebP's own
// limit is 16383).
export const IMAGE_FULL_MAX_DIMENSION = 8192;
export const IMAGE_THUMBNAIL_MAX_DIMENSION = 128;
const FULL_QUALITY = 85;
const THUMBNAIL_QUALITY = 70;
export const IMAGE_OUTPUT_MIME_TYPE = "image/webp";

const DEFAULT_MAX_INPUT_PIXELS = 100_000_000;
const HEIC_DECODE_TIMEOUT_MS = 30_000;
// Native-resolution output makes the worst case (a 100 MP 16-bit PNG) peak at
// ~2 GB and take ~25 s, so one at a time. Real photos: 12 MP ~1 s / ~100 MB,
// 48 MP ~4 s / ~650 MB.
const MAX_CONCURRENT_JOBS = 1;
// Each waiting upload holds its bytes in memory; beyond this, ask the client
// to retry instead of queueing without bound (and past nginx's 60 s timeout).
const MAX_QUEUED_JOBS = 10;
// heif-dec writes uncompressed PNGs: 100 MP at 16 bits is ~600 MB. Anything
// beyond 1 GB is an attack, and the disk is shared with Postgres and Garage.
const HEIC_MAX_OUTPUT_KIB = 1024 * 1024;

export class ImageProcessingBusyError extends Error {
	constructor() {
		super("The server is busy processing other images. Try again shortly.");
		this.name = "ImageProcessingBusyError";
	}
}

// "heif" covers HEIC and AVIF; sharp decodes AVIF itself, HEVC goes through heif-dec.
const ACCEPTED_FORMATS = new Set(["jpeg", "png", "webp", "heif"]);

export class InvalidImageError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "InvalidImageError";
	}
}

export type EncodedImage = {
	data: Buffer;
	width: number;
	height: number;
};

export type ProcessedImage = {
	mimeType: typeof IMAGE_OUTPUT_MIME_TYPE;
	full: EncodedImage;
	thumbnail: EncodedImage;
};

export type ProcessImageOptions = {
	maxInputPixels?: number;
};

let activeJobs = 0;
const jobQueue: (() => void)[] = [];

async function withJobSlot<T>(fn: () => Promise<T>): Promise<T> {
	if (activeJobs >= MAX_CONCURRENT_JOBS && jobQueue.length >= MAX_QUEUED_JOBS) {
		throw new ImageProcessingBusyError();
	}
	while (activeJobs >= MAX_CONCURRENT_JOBS) {
		await new Promise<void>((resolve) => jobQueue.push(resolve));
	}
	activeJobs++;
	try {
		return await fn();
	} finally {
		activeJobs--;
		jobQueue.shift()?.();
	}
}

async function runLibheif(args: string[]): Promise<{
	exitCode: number;
	stdout: string;
	stderr: string;
	timedOut: boolean;
}> {
	let proc: ReturnType<typeof Bun.spawn>;
	try {
		proc = Bun.spawn(args, {
			stdout: "pipe",
			stderr: "pipe",
			timeout: HEIC_DECODE_TIMEOUT_MS,
		});
	} catch (error) {
		throw new Error(
			`heif-dec is not installed (libheif-tools / libheif-examples): ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout as ReadableStream).text(),
		new Response(proc.stderr as ReadableStream).text(),
		proc.exited,
	]);
	return { exitCode, stdout, stderr, timedOut: proc.signalCode !== null };
}

// heif-dec exits 0 on truncated files and fills the missing tiles with green;
// these warnings are the only sign.
const CORRUPT_HEIC_PATTERN =
	/invalid input|unexpected end|end of file|corrupt/i;

// sharp's prebuilt libheif has no HEVC decoder, so iPhone photos are decoded by
// libheif's CLI in a separate process (keeps the Display P3 profile and doesn't
// block the event loop).
async function decodeHevcToPng(input: Uint8Array): Promise<Buffer> {
	const dir = await mkdtemp(join(tmpdir(), "hums-heic-"));
	try {
		const inputPath = join(dir, "input.heic");
		await writeFile(inputPath, input);

		// ulimit -f caps every file heif-dec writes (SIGXFSZ past it). bash
		// counts 1 KiB blocks, POSIX sh 512 B, so the cap is 1-2 GB either way.
		const decoded = await runLibheif([
			"sh",
			"-c",
			`ulimit -f ${HEIC_MAX_OUTPUT_KIB} && exec heif-dec --png-compression-level 0 "$1" "$2"`,
			"heif-dec",
			inputPath,
			join(dir, "output.png"),
		]);
		if (decoded.timedOut) {
			throw new InvalidImageError("HEIC image took too long to decode");
		}
		if (decoded.exitCode === 127) {
			throw new Error(
				"heif-dec is not installed (libheif-tools / libheif-examples)",
			);
		}
		if (decoded.exitCode !== 0 || CORRUPT_HEIC_PATTERN.test(decoded.stderr)) {
			throw new InvalidImageError("HEIC image is damaged or incomplete");
		}

		const outputs = (await readdir(dir)).filter(
			(name) => name.startsWith("output") && name.endsWith(".png"),
		);
		if (outputs.length === 0) {
			throw new InvalidImageError("Could not decode HEIC image");
		}
		if (outputs.length === 1) {
			return await readFile(join(dir, outputs[0]));
		}

		// Several top-level images are written as output-<itemId>.png; use the
		// one heif-info marks as primary.
		const info = await runLibheif(["heif-info", inputPath]);
		const primaryId = /\(id=(\d+)\),\s*primary/.exec(info.stdout)?.[1];
		const primary = primaryId ? `output-${primaryId}.png` : undefined;
		if (!primary || !outputs.includes(primary)) {
			throw new InvalidImageError(
				"Could not find the main image in this HEIC file",
			);
		}
		return await readFile(join(dir, primary));
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

/**
 * Re-encodes an uploaded image to an upright, metadata-free sRGB WebP plus a
 * thumbnail. Re-encoding is also what makes serving user uploads from our own
 * origin safe: nothing but pixels survives.
 */
export async function processImage(
	input: Uint8Array,
	options: ProcessImageOptions = {},
): Promise<ProcessedImage> {
	const limitInputPixels = options.maxInputPixels ?? DEFAULT_MAX_INPUT_PIXELS;

	let metadata: Metadata;
	try {
		metadata = await sharp(input, { limitInputPixels }).metadata();
	} catch (error) {
		if (error instanceof Error && /pixel limit/i.test(error.message)) {
			throw new InvalidImageError("Image dimensions are too large");
		}
		throw new InvalidImageError(
			"Not a readable image. Use JPEG, PNG, WebP or HEIC.",
		);
	}

	if (!metadata.format || !ACCEPTED_FORMATS.has(metadata.format)) {
		throw new InvalidImageError(
			`${metadata.format?.toUpperCase() ?? "This format"} isn't supported. Use JPEG, PNG, WebP or HEIC.`,
		);
	}
	if (
		!metadata.width ||
		!metadata.height ||
		metadata.width * metadata.height > limitInputPixels
	) {
		throw new InvalidImageError("Image dimensions are too large");
	}

	// Phones write one top-level image; heif-dec would decode every one of
	// them, so a small file with hundreds of tile-sharing images is a bomb.
	if (metadata.format === "heif" && (metadata.pages ?? 1) > 1) {
		throw new InvalidImageError(
			"HEIC files with several images (bursts, sequences) aren't supported",
		);
	}

	const isHevc = metadata.format === "heif" && metadata.compression === "hevc";
	const isJpeg = metadata.format === "jpeg";
	return withJobSlot(() => encode(input, { isHevc, isJpeg, limitInputPixels }));
}

async function encode(
	input: Uint8Array,
	options: { isHevc: boolean; isJpeg: boolean; limitInputPixels: number },
): Promise<ProcessedImage> {
	const { isHevc, isJpeg, limitInputPixels } = options;
	try {
		const source = isHevc
			? sharp(await decodeHevcToPng(input), { limitInputPixels })
			: sharp(input, { limitInputPixels });
		const upright = source.rotate();

		const full = await upright
			.clone()
			.resize(IMAGE_FULL_MAX_DIMENSION, IMAGE_FULL_MAX_DIMENSION, {
				fit: "inside",
				withoutEnlargement: true,
			})
			.webp({ quality: FULL_QUALITY })
			.toBuffer({ resolveWithObject: true });

		// JPEG shrink-on-load makes the source the cheap input; anything else
		// would be fully decoded again (up to 100 MP), so shrink the WebP instead.
		const thumbnailSource = isJpeg ? upright.clone() : sharp(full.data);
		const thumbnail = await thumbnailSource
			.resize(IMAGE_THUMBNAIL_MAX_DIMENSION, IMAGE_THUMBNAIL_MAX_DIMENSION, {
				fit: "inside",
				withoutEnlargement: true,
			})
			.webp({ quality: THUMBNAIL_QUALITY })
			.toBuffer({ resolveWithObject: true });

		return {
			mimeType: IMAGE_OUTPUT_MIME_TYPE,
			full: {
				data: full.data,
				width: full.info.width,
				height: full.info.height,
			},
			thumbnail: {
				data: thumbnail.data,
				width: thumbnail.info.width,
				height: thumbnail.info.height,
			},
		};
	} catch (error) {
		if (
			error instanceof InvalidImageError ||
			error instanceof ImageProcessingBusyError
		) {
			throw error;
		}
		if (error instanceof Error && error.message.startsWith("heif-dec")) {
			throw error;
		}
		throw new InvalidImageError("Image is damaged or couldn't be read");
	}
}
