import {
	assertCanAccessPeriod,
	computeOccurrenceEnd,
	computeOccurrenceStart,
	getPeriodById,
	getUserWithRoles,
	plainDateFromDate,
} from "@ecehive/features";
import { prisma, type ShiftAttendanceStatus } from "@ecehive/prisma";
import { TRPCError } from "@trpc/server";
import z from "zod";
import type { TPermissionProtectedProcedureContext } from "../../trpc";

const MAX_RANGE_MS = 8 * 24 * 60 * 60 * 1000;

export const ZListHistorySchema = z
	.object({
		periodId: z.number().min(1),
		/** Range of shifts to show, [start, end). The client sends one week. */
		start: z.date(),
		end: z.date(),
	})
	.refine((v) => v.end > v.start, { message: "end must be after start" })
	.refine((v) => v.end.getTime() - v.start.getTime() <= MAX_RANGE_MS, {
		message: "Range can be at most 8 days",
	});

export type TListHistorySchema = z.infer<typeof ZListHistorySchema>;

export type TListHistoryOptions = {
	ctx: TPermissionProtectedProcedureContext;
	input: TListHistorySchema;
};

/** Status of one person on a shift. "unrecorded" = assigned but no attendance row. */
export type HistoryPersonStatus = ShiftAttendanceStatus | "unrecorded";

export type HistoryPerson = {
	userId: number;
	name: string;
	username: string;
	status: HistoryPersonStatus;
	timeIn: Date | null;
	timeOut: Date | null;
	didArriveLate: boolean;
	didLeaveEarly: boolean;
	isExcused: boolean;
	isMakeup: boolean;
	/** Reason given when dropping */
	droppedNotes: string | null;
	/** Reason the person gave when asking to be excused */
	excuseRequestReason: string | null;
	/** Staff notes when excusing */
	excuseNotes: string | null;
	excusedBy: string | null;
	excusedAt: Date | null;
	/**
	 * For a drop with makeup: the makeup shift. For a makeup: the shift it
	 * replaced. Matched by time since the two rows aren't linked in the database.
	 */
	linkedShift: LinkedShift | null;
};

export type LinkedShift = {
	shiftTypeName: string;
	start: Date;
	end: Date;
};

type AttendanceForLink = {
	id: number;
	userId: number;
	createdAt: Date;
	updatedAt: Date;
};

/** Drop and makeup rows are written in the same transaction, seconds apart */
const LINK_WINDOW_MS = 10_000;

/**
 * List what actually happened on every shift in one week of a period:
 * who was assigned, who showed up, and each person's attendance status.
 * Slots of the same schedule on the same day are combined into one shift.
 */
export async function listHistoryHandler(options: TListHistoryOptions) {
	const { periodId, start: rangeStart, end: rangeEnd } = options.input;

	const period = await getPeriodById(prisma, periodId);
	if (!period) {
		throw new TRPCError({ code: "NOT_FOUND", message: "Period not found" });
	}

	const actor = await getUserWithRoles(prisma, options.ctx.user.id);
	if (!actor) {
		throw new TRPCError({ code: "UNAUTHORIZED", message: "User not found" });
	}
	assertCanAccessPeriod(period, new Set(actor.roles.map((r) => r.id)), {
		isSystemUser: options.ctx.user.isSystemUser,
	});

	// Breaks (period exceptions) overlapping the range. Shifts inside them
	// were never generated, so the client uses this to explain the gap.
	const exceptions = await prisma.periodException.findMany({
		where: { periodId, start: { lt: rangeEnd }, end: { gte: rangeStart } },
		select: { id: true, name: true, start: true, end: true },
		orderBy: { start: "asc" },
	});

	const occurrences = await prisma.shiftOccurrence.findMany({
		where: {
			timestamp: { gte: rangeStart, lt: rangeEnd },
			shiftSchedule: { shiftType: { periodId } },
		},
		include: {
			shiftSchedule: { include: { shiftType: true } },
			users: { select: { id: true, name: true, username: true } },
			attendances: {
				include: {
					user: { select: { id: true, name: true, username: true } },
					reviewedBy: { select: { name: true, username: true } },
				},
			},
		},
		orderBy: [{ timestamp: "asc" }, { slot: "asc" }],
	});

	const linked = await findLinkedShifts(
		occurrences.flatMap((o) => o.attendances),
	);

	const now = new Date();
	const shifts = new Map<
		string,
		{
			key: string;
			scheduleId: number;
			shiftTypeId: number;
			shiftTypeName: string;
			shiftTypeColor: string | null;
			shiftTypeLocation: string;
			date: string;
			dayOfWeek: number;
			startTime: string;
			endTime: string;
			start: Date;
			end: Date;
			slots: number;
			assigned: number;
			people: Map<number, HistoryPerson>;
		}
	>();

	for (const occurrence of occurrences) {
		const schedule = occurrence.shiftSchedule;
		const start = computeOccurrenceStart(
			occurrence.timestamp,
			schedule.startTime,
		);
		const date = plainDateFromDate(start).toString();
		const key = `${schedule.id}-${date}`;

		let shift = shifts.get(key);
		if (!shift) {
			shift = {
				key,
				scheduleId: schedule.id,
				shiftTypeId: schedule.shiftTypeId,
				shiftTypeName: schedule.shiftType.name,
				shiftTypeColor: schedule.shiftType.color,
				shiftTypeLocation: schedule.shiftType.location,
				date,
				dayOfWeek: schedule.dayOfWeek,
				startTime: schedule.startTime,
				endTime: schedule.endTime,
				start,
				end: computeOccurrenceEnd(start, schedule.startTime, schedule.endTime),
				slots: 0,
				assigned: 0,
				people: new Map(),
			};
			shifts.set(key, shift);
		}

		shift.slots += 1;
		shift.assigned += occurrence.users.length;

		// Attendance rows cover everyone who held the shift, including people
		// who dropped it (they are no longer in occurrence.users).
		for (const attendance of occurrence.attendances) {
			shift.people.set(attendance.userId, {
				userId: attendance.userId,
				name: attendance.user.name ?? attendance.user.username,
				username: attendance.user.username,
				status: attendance.status,
				timeIn: attendance.timeIn,
				timeOut: attendance.timeOut,
				didArriveLate: attendance.didArriveLate,
				didLeaveEarly: attendance.didLeaveEarly,
				isExcused: attendance.isExcused,
				isMakeup: attendance.isMakeup,
				droppedNotes: attendance.droppedNotes,
				excuseRequestReason: attendance.excuseRequestReason,
				excuseNotes: attendance.excuseNotes,
				excusedBy: attendance.isExcused
					? (attendance.reviewedBy?.name ??
						attendance.reviewedBy?.username ??
						null)
					: null,
				excusedAt: attendance.isExcused ? attendance.reviewedAt : null,
				linkedShift: linked.get(attendance.id) ?? null,
			});
		}

		// Assigned people with no attendance row yet
		for (const user of occurrence.users) {
			if (shift.people.has(user.id)) continue;
			shift.people.set(user.id, {
				userId: user.id,
				name: user.name ?? user.username,
				username: user.username,
				status: shift.start > now ? "upcoming" : "unrecorded",
				timeIn: null,
				timeOut: null,
				didArriveLate: false,
				didLeaveEarly: false,
				isExcused: false,
				isMakeup: false,
				droppedNotes: null,
				excuseRequestReason: null,
				excuseNotes: null,
				excusedBy: null,
				excusedAt: null,
				linkedShift: null,
			});
		}
	}

	return {
		period: { id: period.id, name: period.name },
		exceptions,
		shifts: Array.from(shifts.values()).map(({ people, ...shift }) => {
			const list = Array.from(people.values()).sort((a, b) =>
				a.name.localeCompare(b.name),
			);
			return {
				...shift,
				attended: list.filter((p) => p.status === "present").length,
				people: list,
			};
		}),
	};
}

/**
 * Pair drops-with-makeup and makeups with each other. Dropping with a makeup
 * updates the dropped row and creates the makeup row in one transaction, so
 * for the same person the makeup's createdAt sits right next to the drop's
 * updatedAt. Returns the other side's shift, keyed by attendance id.
 */
async function findLinkedShifts(
	attendances: (AttendanceForLink & {
		status: ShiftAttendanceStatus;
		isMakeup: boolean;
	})[],
) {
	const result = new Map<number, LinkedShift>();
	const drops = attendances.filter((a) => a.status === "dropped_makeup");
	const makeups = attendances.filter((a) => a.isMakeup);
	if (drops.length === 0 && makeups.length === 0) return result;

	const near = (time: Date) => ({
		gte: new Date(time.getTime() - LINK_WINDOW_MS),
		lte: new Date(time.getTime() + LINK_WINDOW_MS),
	});
	const candidates = await prisma.shiftAttendance.findMany({
		where: {
			OR: [
				...drops.map((d) => ({
					userId: d.userId,
					isMakeup: true,
					createdAt: near(d.updatedAt),
				})),
				...makeups.map((m) => ({
					userId: m.userId,
					status: "dropped_makeup" as ShiftAttendanceStatus,
					updatedAt: near(m.createdAt),
				})),
			],
		},
		select: {
			id: true,
			userId: true,
			isMakeup: true,
			status: true,
			createdAt: true,
			updatedAt: true,
			shiftOccurrence: {
				select: {
					timestamp: true,
					shiftSchedule: {
						select: {
							startTime: true,
							endTime: true,
							shiftType: { select: { name: true } },
						},
					},
				},
			},
		},
	});

	const toShift = (c: (typeof candidates)[number]): LinkedShift => {
		const schedule = c.shiftOccurrence.shiftSchedule;
		const start = computeOccurrenceStart(
			c.shiftOccurrence.timestamp,
			schedule.startTime,
		);
		return {
			shiftTypeName: schedule.shiftType.name,
			start,
			end: computeOccurrenceEnd(start, schedule.startTime, schedule.endTime),
		};
	};

	// Closest match in time wins
	const closest = (
		pool: typeof candidates,
		userId: number,
		time: Date,
		timeOf: (c: (typeof candidates)[number]) => Date,
	) => {
		let best: (typeof candidates)[number] | undefined;
		let bestGap = Number.POSITIVE_INFINITY;
		for (const c of pool) {
			if (c.userId !== userId) continue;
			const gap = Math.abs(timeOf(c).getTime() - time.getTime());
			if (gap <= LINK_WINDOW_MS && gap < bestGap) {
				best = c;
				bestGap = gap;
			}
		}
		return best;
	};

	const makeupPool = candidates.filter((c) => c.isMakeup);
	const dropPool = candidates.filter((c) => c.status === "dropped_makeup");
	for (const d of drops) {
		const match = closest(
			makeupPool,
			d.userId,
			d.updatedAt,
			(c) => c.createdAt,
		);
		if (match) result.set(d.id, toShift(match));
	}
	for (const m of makeups) {
		const match = closest(dropPool, m.userId, m.createdAt, (c) => c.updatedAt);
		if (match) result.set(m.id, toShift(match));
	}
	return result;
}
