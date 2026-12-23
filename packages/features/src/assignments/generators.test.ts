import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Transaction } from "../types/transaction";
import {
	assignUserToScheduleOccurrences,
	unassignUserFromScheduleOccurrences,
} from "./generators";

const USER = 5;
const WEEK1 = new Date("2026-01-05T15:00:00Z");
const WEEK2 = new Date("2026-01-12T15:00:00Z");
/** Before either week, so every occurrence is upcoming */
const BEFORE_WEEK1 = new Date("2026-01-01T12:00:00Z");

function occurrence(id: number, timestamp: Date, userIds: number[]) {
	return { id, timestamp, users: userIds.map((userId) => ({ id: userId })) };
}

type Occurrence = ReturnType<typeof occurrence>;

/** A transaction whose findMany applies the user and start-time filters */
function mockTx({ occurrences = [] as Occurrence[] } = {}) {
	const findMany = vi.fn(
		({
			where,
		}: {
			where: {
				users?: { some: { id: number } };
				timestamp?: { gt: Date };
			};
		}) =>
			Promise.resolve(
				occurrences.filter(
					(occ) =>
						(!where.users ||
							occ.users.some((u) => u.id === where.users?.some.id)) &&
						(!where.timestamp || occ.timestamp > where.timestamp.gt),
				),
			),
	);
	const update = vi.fn().mockResolvedValue({ id: USER });
	const tx = {
		shiftOccurrence: { findMany },
		user: { update },
	} as unknown as Transaction;
	return { tx, update, findMany };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(BEFORE_WEEK1);
});

afterEach(() => {
	vi.useRealTimers();
});

describe("assignUserToScheduleOccurrences", () => {
	it("connects the emptiest slot of every week in one update", async () => {
		const { tx, update, findMany } = mockTx({
			occurrences: [
				occurrence(1, WEEK1, [1, 2]),
				occurrence(2, WEEK1, [3]),
				occurrence(3, WEEK2, []),
				occurrence(4, WEEK2, [4]),
			],
		});

		await assignUserToScheduleOccurrences(tx, 10, USER);

		expect(findMany).toHaveBeenCalledTimes(1);
		expect(update).toHaveBeenCalledTimes(1);
		expect(update.mock.calls[0][0]).toMatchObject({
			where: { id: USER },
			data: { shiftOccurrences: { connect: [{ id: 2 }, { id: 3 }] } },
		});
	});

	it("gives ties to the first slot", async () => {
		const { tx, update } = mockTx({
			occurrences: [occurrence(1, WEEK1, [1]), occurrence(2, WEEK1, [2])],
		});

		await assignUserToScheduleOccurrences(tx, 10, USER);

		expect(update.mock.calls[0][0].data.shiftOccurrences.connect).toEqual([
			{ id: 1 },
		]);
	});

	it("skips weeks the user already has a slot in", async () => {
		const { tx, update } = mockTx({
			occurrences: [
				occurrence(1, WEEK1, [USER]),
				occurrence(2, WEEK1, []),
				occurrence(3, WEEK2, []),
			],
		});

		await assignUserToScheduleOccurrences(tx, 10, USER);

		expect(update.mock.calls[0][0].data.shiftOccurrences.connect).toEqual([
			{ id: 3 },
		]);
	});

	it("writes nothing when every week is already assigned", async () => {
		const { tx, update } = mockTx({
			occurrences: [occurrence(1, WEEK1, [USER]), occurrence(2, WEEK1, [])],
		});

		await assignUserToScheduleOccurrences(tx, 10, USER);

		expect(update).not.toHaveBeenCalled();
	});

	it("skips weeks that have already started", async () => {
		// Registering mid-term, between week 1 and week 2
		vi.setSystemTime(new Date("2026-01-08T12:00:00Z"));
		const { tx, update } = mockTx({
			occurrences: [occurrence(1, WEEK1, []), occurrence(2, WEEK2, [])],
		});

		await assignUserToScheduleOccurrences(tx, 10, USER);

		expect(update.mock.calls[0][0].data.shiftOccurrences.connect).toEqual([
			{ id: 2 },
		]);
	});

	it("skips a shift that is in progress", async () => {
		vi.setSystemTime(new Date(WEEK1.getTime() + 10 * 60_000));
		const { tx, update } = mockTx({
			occurrences: [occurrence(1, WEEK1, [])],
		});

		await assignUserToScheduleOccurrences(tx, 10, USER);

		expect(update).not.toHaveBeenCalled();
	});
});

describe("unassignUserFromScheduleOccurrences", () => {
	it("disconnects the user's occurrences in one update", async () => {
		const { tx, update } = mockTx({
			occurrences: [
				occurrence(1, WEEK1, [USER]),
				occurrence(2, WEEK1, [1]),
				occurrence(3, WEEK2, [USER]),
			],
		});

		await unassignUserFromScheduleOccurrences(tx, 10, USER);

		expect(update).toHaveBeenCalledTimes(1);
		expect(update.mock.calls[0][0]).toMatchObject({
			where: { id: USER },
			data: { shiftOccurrences: { disconnect: [{ id: 1 }, { id: 3 }] } },
		});
	});

	it("writes nothing when the user has no occurrences", async () => {
		const { tx, update } = mockTx();

		await unassignUserFromScheduleOccurrences(tx, 10, USER);

		expect(update).not.toHaveBeenCalled();
	});

	it("keeps weeks that have already started", async () => {
		// Unregistering mid-term, between week 1 and week 2
		vi.setSystemTime(new Date("2026-01-08T12:00:00Z"));
		const { tx, update } = mockTx({
			occurrences: [occurrence(1, WEEK1, [USER]), occurrence(3, WEEK2, [USER])],
		});

		await unassignUserFromScheduleOccurrences(tx, 10, USER);

		expect(update.mock.calls[0][0].data.shiftOccurrences.disconnect).toEqual([
			{ id: 3 },
		]);
	});
});
