import type { trpc } from "@ecehive/trpc/client";

export const MAX_IMAGES_PER_ITEM = 10;
// Matches the server cap (decimal MB, so it fits under nginx's 10 MiB body limit).
export const MAX_UPLOAD_BYTES = 10_000_000;
export const ACCEPTED_IMAGE_EXTENSIONS = [
	"jpg",
	"jpeg",
	"png",
	"webp",
	"heic",
	"heif",
] as const;
export const ACCEPTED_IMAGE_INPUT = [
	"image/jpeg",
	"image/png",
	"image/webp",
	"image/heic",
	"image/heif",
	...ACCEPTED_IMAGE_EXTENSIONS.map((ext) => `.${ext}`),
].join(",");

export type ItemImage = Awaited<
	ReturnType<typeof trpc.inventory.images.list.query>
>[number];

export type UploadItemImageResult = {
	image: ItemImage;
	duplicate: boolean;
};

export class ImageUploadError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
		this.name = "ImageUploadError";
	}
}

export function itemImagesQueryKey(itemId: string) {
	return ["inventory", "items", itemId, "images"] as const;
}

export function hasAcceptedImageExtension(fileName: string): boolean {
	const ext = fileName.split(".").pop()?.toLowerCase();
	return (ACCEPTED_IMAGE_EXTENSIONS as readonly string[]).includes(ext ?? "");
}

export function formatMegabytes(bytes: number): string {
	return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/** Problems that can be reported before uploading anything. */
export function checkImageFile(file: File): string | null {
	if (file.size > MAX_UPLOAD_BYTES) {
		const size = formatMegabytes(file.size);
		const limit = formatMegabytes(MAX_UPLOAD_BYTES);
		return size === limit
			? `${file.name} is just over the ${limit} limit`
			: `${file.name} is ${size}; the limit is ${limit}`;
	}
	if (
		!file.type.startsWith("image/") &&
		!hasAcceptedImageExtension(file.name)
	) {
		return `${file.name} is not a JPEG, PNG, WebP or HEIC image`;
	}
	return null;
}

function errorMessageFor(xhr: XMLHttpRequest): string {
	try {
		const body = JSON.parse(xhr.responseText) as { error?: unknown };
		if (typeof body.error === "string") return body.error;
	} catch {
		// nginx error pages are HTML
	}
	if (xhr.status === 413) {
		return `File is too large (max ${formatMegabytes(MAX_UPLOAD_BYTES)})`;
	}
	return `Upload failed (${xhr.status || "network error"})`;
}

/**
 * Uploads one image to an item. Uses XHR rather than fetch for upload progress.
 */
export function uploadItemImage(
	itemId: string,
	file: File,
	options: {
		onProgress?: (fraction: number) => void;
		signal?: AbortSignal;
	} = {},
): Promise<UploadItemImageResult> {
	return new Promise((resolve, reject) => {
		const xhr = new XMLHttpRequest();
		xhr.open(
			"POST",
			`/api/inventory/items/${encodeURIComponent(itemId)}/images`,
		);
		const token = localStorage.getItem("auth_token");
		if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);

		xhr.upload.onprogress = (event) => {
			if (event.lengthComputable)
				options.onProgress?.(event.loaded / event.total);
		};
		xhr.onload = () => {
			if (xhr.status >= 200 && xhr.status < 300) {
				try {
					resolve(JSON.parse(xhr.responseText) as UploadItemImageResult);
				} catch {
					reject(
						new ImageUploadError("Unexpected server response", xhr.status),
					);
				}
				return;
			}
			reject(new ImageUploadError(errorMessageFor(xhr), xhr.status));
		};
		xhr.onerror = () =>
			reject(new ImageUploadError("Network error while uploading", 0));
		xhr.onabort = () => reject(new ImageUploadError("Upload cancelled", 0));
		options.signal?.addEventListener("abort", () => xhr.abort(), {
			once: true,
		});

		const body = new FormData();
		body.append("file", file, file.name);
		xhr.send(body);
	});
}
