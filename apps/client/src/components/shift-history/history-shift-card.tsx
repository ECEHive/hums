import type { trpc } from "@ecehive/trpc/client";
import { Clock, MapPin, User, Users } from "lucide-react";
import {
	getHeatmapStyles,
	useIsDarkMode,
} from "@/components/schedule-overview/overview-heatmap-grid";
import { Badge } from "@/components/ui/badge";
import { dayjs, formatTimeRange, getAppTimezone } from "@/lib/timezone";
import { cn } from "@/lib/utils";

export type HistoryData = Awaited<
	ReturnType<typeof trpc.shiftAttendances.listHistory.query>
>;
export type HistoryShift = HistoryData["shifts"][number];
type HistoryPerson = HistoryShift["people"][number];

const TONES = {
	good: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
	warn: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
	bad: "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300",
	muted: "border-muted-foreground/30 bg-muted text-muted-foreground",
};

/** How a person's shift went, in plain words, with a color for how it went */
function getStatus(person: HistoryPerson): { label: string; tone: string } {
	switch (person.status) {
		case "present": {
			if (person.didArriveLate && person.didLeaveEarly)
				return { label: "Late + left early", tone: TONES.warn };
			if (person.didArriveLate)
				return { label: "Arrived late", tone: TONES.warn };
			if (person.didLeaveEarly)
				return { label: "Left early", tone: TONES.warn };
			return { label: "On time", tone: TONES.good };
		}
		case "absent":
			return { label: "Absent", tone: TONES.bad };
		case "dropped":
			return { label: "Dropped", tone: TONES.muted };
		case "dropped_makeup":
			return { label: "Dropped (made up)", tone: TONES.muted };
		case "excused":
			return { label: "Excused", tone: TONES.muted };
		case "upcoming":
			return { label: "Upcoming", tone: TONES.muted };
		default:
			return { label: "No record", tone: TONES.muted };
	}
}

function formatTap(date: Date | null) {
	return date ? dayjs(date).tz(getAppTimezone()).format("h:mm A") : "—";
}

const isDropped = (p: HistoryPerson) =>
	p.status === "dropped" || p.status === "dropped_makeup";

/** "Tue, Dec 2 · 2:00 – 2:30 PM · Laser" */
function formatLinkedShift(shift: NonNullable<HistoryPerson["linkedShift"]>) {
	const tz = getAppTimezone();
	const start = dayjs(shift.start).tz(tz);
	const end = dayjs(shift.end).tz(tz);
	return `${start.format("ddd, MMM D")} · ${start.format("h:mm")} – ${end.format("h:mm A")} · ${shift.shiftTypeName}`;
}

/** Why someone dropped or was excused, and where they made it up */
function PersonDetails({ person }: { person: HistoryPerson }) {
	const lines: { label: string; value: string }[] = [];
	if (isDropped(person) && person.droppedNotes) {
		lines.push({ label: "Drop reason", value: person.droppedNotes });
	}
	if (person.status === "dropped_makeup") {
		lines.push({
			label: "Made up on",
			value: person.linkedShift
				? formatLinkedShift(person.linkedShift)
				: "Unknown shift",
		});
	}
	if (person.isMakeup && person.linkedShift) {
		lines.push({
			label: "Makeup for",
			value: formatLinkedShift(person.linkedShift),
		});
	}
	if (person.isExcused) {
		if (person.excuseRequestReason) {
			lines.push({ label: "Excuse reason", value: person.excuseRequestReason });
		}
		if (person.excuseNotes) {
			lines.push({ label: "Staff notes", value: person.excuseNotes });
		}
		if (person.excusedBy) {
			lines.push({
				label: "Excused by",
				value: person.excusedAt
					? `${person.excusedBy} on ${dayjs(person.excusedAt).tz(getAppTimezone()).format("MMM D")}`
					: person.excusedBy,
			});
		}
	}
	if (lines.length === 0) return null;
	return (
		<dl className="mt-1.5 w-full space-y-0.5 rounded-md bg-muted/50 px-2.5 py-1.5 text-xs">
			{lines.map((line) => (
				<div key={line.label} className="flex gap-2">
					<dt className="shrink-0 text-muted-foreground">{line.label}:</dt>
					<dd className="min-w-0 break-words">{line.value}</dd>
				</div>
			))}
		</dl>
	);
}

/** One shift type at one time: who held it and how their attendance went */
export function HistoryShiftCard({ shift }: { shift: HistoryShift }) {
	const isDarkMode = useIsDarkMode();
	// Before a shift starts there's no attendance yet, so count who's assigned
	const upcoming = new Date(shift.start) > new Date();
	const count = upcoming ? shift.assigned : shift.attended;
	const heatmap = getHeatmapStyles(count, shift.slots, isDarkMode);
	const percent = shift.slots > 0 ? Math.round((count / shift.slots) * 100) : 0;

	// People holding a slot first, then people who dropped it
	const people = [
		...shift.people.filter((p) => !isDropped(p)),
		...shift.people.filter(isDropped),
	];
	const openSlots = Math.max(0, shift.slots - shift.assigned);

	return (
		<div
			className={cn(
				"rounded-xl border-2 p-4",
				upcoming
					? "border-dashed border-muted-foreground/40"
					: count === 0 && "border-muted bg-muted/20",
			)}
			style={
				!upcoming && count > 0
					? { borderColor: heatmap.style.borderColor }
					: undefined
			}
		>
			<div className="mb-2 flex items-center gap-2">
				{shift.shiftTypeColor && (
					<div
						className="h-3 w-3 shrink-0 rounded-full shadow-sm ring-2 ring-white dark:ring-gray-800"
						style={{ backgroundColor: shift.shiftTypeColor }}
					/>
				)}
				<h4 className="truncate font-semibold">{shift.shiftTypeName}</h4>
			</div>

			<div className="flex flex-wrap gap-3 text-sm text-muted-foreground">
				<span className="flex items-center gap-1">
					<Clock className="h-3.5 w-3.5" />
					{formatTimeRange(shift.startTime, shift.endTime)}
				</span>
				<span className="flex items-center gap-1">
					<MapPin className="h-3.5 w-3.5" />
					{shift.shiftTypeLocation}
				</span>
			</div>

			<div className="mt-3">
				<div className="mb-1.5 flex items-center gap-2">
					<Users className="h-3.5 w-3.5 text-muted-foreground" />
					<span className="text-xs text-muted-foreground">
						{count} / {shift.slots} {upcoming ? "assigned" : "showed up"} (
						{percent}%)
					</span>
				</div>
				<div className="flex gap-1">
					{Array.from({ length: shift.slots }, (_, i) => (
						<div
							key={i}
							className={cn(
								"h-2 max-w-8 flex-1 rounded-full",
								i >= count
									? "bg-muted/60"
									: upcoming
										? "bg-muted-foreground/40"
										: "bg-cyan-500/70",
							)}
						/>
					))}
				</div>
			</div>

			<div className="mt-3 space-y-1">
				<div className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
					<User className="h-3 w-3" />
					Attendance:
				</div>
				{people.length === 0 && openSlots === 0 && (
					<p className="text-xs italic text-muted-foreground">
						No one assigned
					</p>
				)}
				<ul className="divide-y">
					{people.map((person) => {
						const status = getStatus(person);
						return (
							<li
								key={person.userId}
								className={cn(
									"flex flex-wrap items-center gap-x-3 gap-y-1 py-2",
									isDropped(person) && "opacity-70",
								)}
							>
								<div className="min-w-0 flex-1">
									<p className="truncate text-sm font-medium">{person.name}</p>
									{!isDropped(person) && (
										<p className="text-xs tabular-nums text-muted-foreground">
											In {formatTap(person.timeIn)} · Out{" "}
											{formatTap(person.timeOut)}
										</p>
									)}
								</div>
								<div className="flex flex-wrap items-center gap-1">
									{person.isMakeup && <Badge variant="outline">Makeup</Badge>}
									{person.isExcused && person.status !== "excused" && (
										<Badge variant="outline">Excused</Badge>
									)}
									<Badge variant="outline" className={status.tone}>
										{status.label}
									</Badge>
								</div>
								<PersonDetails person={person} />
							</li>
						);
					})}
					{Array.from({ length: openSlots }, (_, i) => (
						<li
							key={`open-${i}`}
							className="py-2 text-xs italic text-muted-foreground"
						>
							Open slot (no one assigned)
						</li>
					))}
				</ul>
			</div>
		</div>
	);
}
