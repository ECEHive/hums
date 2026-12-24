import sharp, { type Sharp } from "sharp";
import { describe, expect, it } from "vitest";
import {
	IMAGE_FULL_MAX_DIMENSION,
	IMAGE_THUMBNAIL_MAX_DIMENSION,
	InvalidImageError,
	processImage,
} from "./process-image";

function solid(width: number, height: number, channels: 3 | 4 = 3): Sharp {
	return sharp({
		create: {
			width,
			height,
			channels,
			background:
				channels === 4
					? { r: 255, g: 0, b: 0, alpha: 0.5 }
					: { r: 0, g: 128, b: 255 },
		},
	});
}

describe("processImage", () => {
	it("keeps native resolution and makes a thumbnail, both WebP", async () => {
		const input = await solid(4000, 3000).jpeg().toBuffer();
		const result = await processImage(input);

		expect(result.mimeType).toBe("image/webp");
		expect(result.full).toMatchObject({ width: 4000, height: 3000 });
		expect(result.thumbnail.width).toBe(IMAGE_THUMBNAIL_MAX_DIMENSION);
		expect(result.thumbnail.height).toBe(96);
		expect((await sharp(result.full.data).metadata()).format).toBe("webp");
		expect((await sharp(result.thumbnail.data).metadata()).format).toBe("webp");
	});

	it("caps the long edge of oversized images", async () => {
		const input = await solid(10000, 1000).png().toBuffer();
		const result = await processImage(input);

		expect(result.full).toMatchObject({
			width: IMAGE_FULL_MAX_DIMENSION,
			height: 819,
		});
	});

	it("does not enlarge small images", async () => {
		const input = await solid(64, 32).png().toBuffer();
		const result = await processImage(input);

		expect(result.full).toMatchObject({ width: 64, height: 32 });
		expect(result.thumbnail).toMatchObject({ width: 64, height: 32 });
	});

	it("applies EXIF orientation and strips metadata", async () => {
		const input = await solid(400, 300)
			.jpeg()
			.withMetadata({
				orientation: 6,
				exif: { IFD0: { Copyright: "secret-gps-stand-in" } },
			})
			.toBuffer();
		const result = await processImage(input);
		const metadata = await sharp(result.full.data).metadata();

		expect(result.full).toMatchObject({ width: 300, height: 400 });
		expect(metadata.exif).toBeUndefined();
		expect(metadata.orientation).toBeUndefined();
		expect(result.full.data.includes("secret-gps-stand-in")).toBe(false);
	});

	it("keeps transparency", async () => {
		const input = await solid(50, 50, 4).png().toBuffer();
		const result = await processImage(input);

		expect((await sharp(result.full.data).metadata()).hasAlpha).toBe(true);
	});

	it("rejects non-images", async () => {
		await expect(
			processImage(new TextEncoder().encode("<html>hi</html>")),
		).rejects.toBeInstanceOf(InvalidImageError);
	});

	it("rejects SVG even though sharp can render it", async () => {
		const svg = new TextEncoder().encode(
			'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>',
		);
		await expect(processImage(svg)).rejects.toThrow(/SVG isn't supported/);
	});

	it("rejects GIF and TIFF", async () => {
		const gif = await solid(10, 10).gif().toBuffer();
		const tiff = await solid(10, 10).tiff().toBuffer();
		await expect(processImage(gif)).rejects.toBeInstanceOf(InvalidImageError);
		await expect(processImage(tiff)).rejects.toBeInstanceOf(InvalidImageError);
	});

	it("rejects images over the pixel limit before decoding", async () => {
		const input = await solid(200, 200).png().toBuffer();
		await expect(
			processImage(input, { maxInputPixels: 10_000 }),
		).rejects.toThrow(/too large/);
	});

	it("rejects truncated files", async () => {
		const input = await solid(800, 600).jpeg().toBuffer();
		await expect(processImage(input.subarray(0, 200))).rejects.toBeInstanceOf(
			InvalidImageError,
		);
	});
});
