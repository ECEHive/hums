import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
	classifyZipEntries,
	extractZipEntries,
	listZipEntries,
	lookUpSkus,
	parseZipEntryPath,
	planImport,
	type ZipImageEntry,
} from "./zip-image-import";

const entry = (path: string) => parseZipEntryPath(path) as ZipImageEntry;

describe("parseZipEntryPath", () => {
	it("skips folders, macOS metadata, hidden files and non-images", () => {
		expect(parseZipEntryPath("photos/")).toBeNull();
		expect(parseZipEntryPath("__MACOSX/photos/._ABC.jpg")).toBeNull();
		expect(parseZipEntryPath("photos/.DS_Store")).toBeNull();
		expect(parseZipEntryPath("photos/readme.txt")).toBeNull();
		expect(parseZipEntryPath("photos/.jpg")).toBeNull();
	});

	it("offers the whole stem first, then the stem without _N", () => {
		expect(entry("a/b/ABC-1_2.HEIC").candidates).toEqual([
			{ sku: "ABC-1_2", order: 1 },
			{ sku: "ABC-1", order: 2 },
		]);
		expect(entry("XYZ.jpg").candidates).toEqual([{ sku: "XYZ", order: 1 }]);
	});

	it("handles Windows backslash paths", () => {
		const parsed = entry("photos\\sub\\ABC_2.jpg");
		expect(parsed.fileName).toBe("ABC_2.jpg");
		expect(parsed.candidates[1]).toEqual({ sku: "ABC", order: 2 });
	});

	it("drops candidates longer than a SKU can be", () => {
		expect(entry(`${"x".repeat(101)}.jpg`).candidates).toEqual([]);
		expect(entry(`${"x".repeat(100)}_2.jpg`).candidates).toEqual([
			{ sku: "x".repeat(100), order: 2 },
		]);
	});
});

describe("classifyZipEntries", () => {
	it("skips unsupported compression, oversized, duplicate and non-image entries", () => {
		const { entries, skipped } = classifyZipEntries([
			{ path: "a/OK.jpg", compression: 8, size: 1000 },
			{ path: "a/BZ.jpg", compression: 12 },
			{ path: "a/BIG.jpg", compression: 0, size: 11 * 1024 * 1024 },
			{ path: "a/OK.jpg", compression: 8 },
			{ path: "a/notes.txt", compression: 8 },
			{ path: "__MACOSX/a/._OK.jpg", compression: 8 },
			{ path: "a/", compression: 0 },
		]);
		expect(entries.map((e) => e.fileName)).toEqual(["OK.jpg"]);
		expect(skipped.map((s) => s.path)).toEqual([
			"a/BZ.jpg",
			"a/BIG.jpg",
			"a/OK.jpg",
			"a/notes.txt",
		]);
	});
});

describe("planImport", () => {
	const items = [
		{ id: "1", sku: "ABC", name: "Thing", imageCount: 0 },
		{ id: "2", sku: "SKU_2", name: "Underscore SKU", imageCount: 0 },
		{ id: "3", sku: "FULL", name: "Nearly full", imageCount: 9 },
		{ id: "4", sku: "case-x", name: "lower", imageCount: 0 },
		{ id: "5", sku: "CASE-X", name: "upper", imageCount: 0 },
	];

	it("matches case-insensitively and orders by suffix", () => {
		const plan = planImport(
			[
				entry("abc_10.jpg"),
				entry("abc_3.jpg"),
				entry("ABC.png"),
				entry("Abc_2.webp"),
			],
			items,
		);
		expect(plan.items).toHaveLength(1);
		expect(plan.items[0].images.map((i) => i.fileName)).toEqual([
			"ABC.png",
			"Abc_2.webp",
			"abc_3.jpg",
			"abc_10.jpg",
		]);
	});

	it("prefers an exact SKU that itself ends in _N", () => {
		const plan = planImport([entry("SKU_2.jpg")], items);
		expect(plan.items[0].item.id).toBe("2");
	});

	it("needs an exact-case match when SKUs differ only by case", () => {
		const plan = planImport(
			[entry("CASE-X.jpg"), entry("case-x.jpg"), entry("Case-X.jpg")],
			items,
		);
		expect(plan.items.map((i) => i.item.id).sort()).toEqual(["4", "5"]);
		expect(plan.skipped.map((s) => s.path)).toEqual(["Case-X.jpg"]);
	});

	it("reports unmatched files and images over the per-item limit", () => {
		const plan = planImport(
			[entry("NOPE.jpg"), entry("FULL.jpg"), entry("FULL_2.jpg")],
			items,
		);
		expect(plan.unmatched.map((e) => e.fileName)).toEqual(["NOPE.jpg"]);
		expect(plan.items[0].images.map((i) => i.fileName)).toEqual(["FULL.jpg"]);
		expect(plan.items[0].overLimit.map((i) => i.fileName)).toEqual([
			"FULL_2.jpg",
		]);
	});
});

describe("lookUpSkus", () => {
	it("batches large lookups", async () => {
		const batches: number[] = [];
		await lookUpSkus(
			Array.from({ length: 12001 }, (_, i) => `S${i}`),
			async (batch) => {
				batches.push(batch.length);
				return [];
			},
		);
		expect(batches).toEqual([5000, 5000, 2001]);
	});
});

describe("zip streaming", () => {
	const zip = new Blob([
		zipSync({
			"photos/ABC.jpg": strToU8("first"),
			"photos/skip.jpg": strToU8("skipped"),
			"photos/ABC_2.jpg": [strToU8("second"), { level: 0 }],
		}),
	]);

	it("lists entries with compression and size", async () => {
		expect(await listZipEntries(zip)).toEqual([
			{ path: "photos/ABC.jpg", compression: 8, size: 5 },
			{ path: "photos/skip.jpg", compression: 8, size: 7 },
			{ path: "photos/ABC_2.jpg", compression: 0, size: 6 },
		]);
	});

	it("extracts only wanted entries", async () => {
		const seen: Record<string, string> = {};
		await extractZipEntries(
			zip,
			new Set(["photos/ABC.jpg", "photos/ABC_2.jpg"]),
			async (e) => {
				if ("file" in e) seen[e.file.name] = await e.file.text();
			},
		);
		expect(seen).toEqual({ "ABC.jpg": "first", "ABC_2.jpg": "second" });
	});
});
