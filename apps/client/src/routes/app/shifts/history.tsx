import { trpc } from "@ecehive/trpc/client";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import {
	CalendarDays,
	CalendarIcon,
	CalendarOff,
	ChevronLeft,
	ChevronRight,
} from "lucide-react";
import { useMemo, useState } from "react";
import { RequirePermissions } from "@/auth/AuthProvider";
import { PeriodNotSelected } from "@/components/errors/period-not-selected";
import { MissingPermissions } from "@/components/guards/missing-permissions";
import {
	Page,
	PageContent,
	PageDescription,
	PageHeader,
	PageTitle,
} from "@/components/layout";
import { usePeriod } from "@/components/providers/period-provider";
import {
	calculateBlockSize,
	formatCompactTime,
	groupSchedulesByDayAndTimeBlock,
	OverviewHeatmapGrid,
	type OverviewSchedule,
} from "@/components/schedule-overview";
import {
	getHeatmapStyles,
	useIsDarkMode,
} from "@/components/schedule-overview/overview-heatmap-grid";
import {
	type HistoryShift,
	HistoryShiftCard,
} from "@/components/shift-history/history-shift-card";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import {
	ResizableHandle,
	ResizablePanel,
	ResizablePanelGroup,
} from "@/components/ui/resizable";
import { Spinner } from "@/components/ui/spinner";
import { useIsMobile } from "@/hooks/use-mobile";
import type { RequiredPermissions } from "@/lib/permissions";
import { dayjs, getAppTimezone } from "@/lib/timezone";

export const permissions = ["shift_schedules.list"] as RequiredPermissions;

export const Route = createFileRoute("/app/shifts/history")({
	component: () =>
		RequirePermissions({
			permissions,
			children: <ShiftHistoryPage />,
			forbiddenFallback: <MissingPermissions />,
		}),
});

/** Same swatches as the schedule heatmap legend, worded for attendance */
function HistoryLegend() {
	const isDarkMode = useIsDarkMode();
	const full = getHeatmapStyles(1, 1, isDarkMode).style;
	const partial = getHeatmapStyles(1, 2, isDarkMode).style;
	return (
		<div className="flex flex-wrap items-center gap-4 text-xs">
			<div className="flex items-center gap-1.5">
				<div
					className="h-3 w-3 rounded border"
					style={{
						backgroundColor: full.backgroundColor,
						borderColor: full.borderColor,
					}}
				/>
				<span>All slots showed up</span>
			</div>
			<div className="flex items-center gap-1.5">
				<div
					className="h-3 w-3 rounded border"
					style={{
						backgroundColor: partial.backgroundColor,
						borderColor: partial.borderColor,
					}}
				/>
				<span>Some showed up</span>
			</div>
			<div className="flex items-center gap-1.5">
				<div className="h-3 w-3 rounded border border-muted bg-muted/40" />
				<span>No one showed up</span>
			</div>
			<div className="flex items-center gap-1.5">
				<div className="h-3 w-3 rounded border border-dashed border-muted-foreground/60 bg-muted/20" />
				<span>Upcoming (assigned)</span>
			</div>
		</div>
	);
}

/** Today, in the app time zone */
function today() {
	return dayjs().tz(getAppTimezone()).startOf("day");
}

const DATE_KEY_FORMAT = "YYYY-MM-DD";

/** "Nov 24 – Nov 27" for a break, in the app time zone */
function formatExceptionRange(exception: { start: Date; end: Date }) {
	const tz = getAppTimezone();
	const start = dayjs(exception.start).tz(tz);
	const end = dayjs(exception.end).tz(tz);
	return start.isSame(end, "day")
		? start.format("MMM D")
		: `${start.format("MMM D")} – ${end.format("MMM D")}`;
}

function ShiftHistoryPage() {
	const { period: periodId } = usePeriod();
	const isMobile = useIsMobile();
	const [day, setDay] = useState(today);
	const [pickerOpen, setPickerOpen] = useState(false);
	// Selected cell: column index (shift type) + start of the half-hour block
	const [selectedCell, setSelectedCell] = useState<{
		column: number;
		timeBlock: number;
	} | null>(null);

	const isToday = day.isSame(today(), "day");

	const { data, isLoading, error } = useQuery({
		queryKey: ["shiftHistory", periodId, day.format(DATE_KEY_FORMAT)],
		queryFn: () =>
			trpc.shiftAttendances.listHistory.query({
				periodId: periodId as number,
				start: day.toDate(),
				end: day.add(1, "day").toDate(),
			}),
		enabled: periodId !== null,
	});

	// The heatmap grid draws one column per "day". Here each column is a shift
	// type instead, so every shift gets its shift type's column index as its
	// day. Past shifts count who showed up; upcoming shifts count who's assigned.
	const grid = useMemo(() => {
		const now = new Date();
		const shifts = data?.shifts ?? [];
		const types = Array.from(
			new Map(
				shifts.map((s) => [
					s.shiftTypeId,
					{
						name: s.shiftTypeName,
						location: s.shiftTypeLocation,
						color: s.shiftTypeColor,
					},
				]),
			),
		).sort(([, a], [, b]) => a.name.localeCompare(b.name));
		const columnOf = new Map(types.map(([id], index) => [id, index]));

		const upcomingIds = new Set(
			shifts.filter((s) => new Date(s.start) > now).map((s) => s.scheduleId),
		);
		const schedules: OverviewSchedule[] = shifts.map((s) => {
			const count = upcomingIds.has(s.scheduleId) ? s.assigned : s.attended;
			return {
				id: s.scheduleId,
				shiftTypeId: s.shiftTypeId,
				shiftTypeName: s.shiftTypeName,
				shiftTypeColor: s.shiftTypeColor,
				shiftTypeLocation: s.shiftTypeLocation,
				slots: s.slots,
				dayOfWeek: columnOf.get(s.shiftTypeId) ?? 0,
				startTime: s.startTime,
				endTime: s.endTime,
				users: [],
				filledSlots: count,
				availableSlots: s.slots - count,
			};
		});
		const blockSize = calculateBlockSize(schedules);
		const blocks = groupSchedulesByDayAndTimeBlock(schedules, blockSize);
		const starts = new Set<number>();
		for (const [key, block] of blocks) {
			starts.add(Number(key.split("-")[1]));
			block.upcoming = block.schedules.every((s) => upcomingIds.has(s.id));
		}
		return {
			shiftsById: new Map<number, HistoryShift>(
				shifts.map((s) => [s.scheduleId, s]),
			),
			blockSize,
			blocks,
			timeBlockStarts: Array.from(starts).sort((a, b) => a - b),
			columns: types.map(([, t], index) => ({
				value: index,
				label: t.name,
				short: t.name,
				letter: t.name.charAt(0),
			})),
			// Location under each shift type name
			subtitles: new Map(types.map(([, t], index) => [index, t.location])),
			// Shift type color across the top of each column
			colors: new Map(
				types.flatMap(([, t], index) =>
					t.color ? [[index, t.color] as [number, string]] : [],
				),
			),
		};
	}, [data]);

	const selectedShifts = useMemo(() => {
		if (!selectedCell) return [];
		const key = `${selectedCell.column}-${selectedCell.timeBlock}`;
		return (grid.blocks.get(key)?.schedules ?? [])
			.map((s) => grid.shiftsById.get(s.id))
			.filter((s): s is HistoryShift => s !== undefined);
	}, [selectedCell, grid]);

	// A break covering part or all of this day, if any
	const exception = data?.exceptions[0];

	const changeDay = (next: typeof day) => {
		setDay(next);
		setSelectedCell(null);
	};

	if (periodId === null) {
		return <PeriodNotSelected />;
	}

	const gridPane = isLoading ? (
		<div className="flex flex-1 items-center justify-center">
			<Spinner className="h-8 w-8" />
		</div>
	) : error ? (
		<div className="flex flex-1 items-center justify-center p-8 text-sm text-destructive">
			{error.message}
		</div>
	) : grid.columns.length === 0 && exception ? (
		<div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
			<CalendarOff className="mb-4 h-12 w-12 text-muted-foreground/50" />
			<h3 className="mb-1 text-lg font-medium">{exception.name}</h3>
			<p className="text-sm text-muted-foreground">
				No shifts during this break ({formatExceptionRange(exception)}).
			</p>
		</div>
	) : grid.columns.length === 0 ? (
		<div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
			<CalendarDays className="mb-4 h-12 w-12 text-muted-foreground/50" />
			<h3 className="mb-1 text-lg font-medium">No shifts on this day</h3>
			<p className="text-sm text-muted-foreground">
				Pick another day, or check the selected period.
			</p>
		</div>
	) : (
		<>
			<div className="shrink-0 border-b bg-muted/30 px-4 py-2">
				<HistoryLegend />
			</div>
			<OverviewHeatmapGrid
				visibleDays={grid.columns}
				timeBlockStarts={grid.timeBlockStarts}
				blockSize={grid.blockSize}
				blocks={grid.blocks}
				selectedBlock={
					selectedCell
						? {
								dayOfWeek: selectedCell.column,
								timeBlock: selectedCell.timeBlock,
							}
						: null
				}
				onSelectBlock={(column, timeBlock) =>
					setSelectedCell({ column, timeBlock })
				}
				daySubtitles={grid.subtitles}
				dayColors={grid.colors}
				showCurrentTime={false}
			/>
		</>
	);

	const detailsPane = selectedCell ? (
		<>
			<div className="border-b p-4">
				<h3 className="text-lg font-semibold">
					{grid.columns[selectedCell.column]?.label}
				</h3>
				<p className="text-sm text-muted-foreground">
					{day.format("dddd, MMM D")} at{" "}
					{formatCompactTime(selectedCell.timeBlock)}
				</p>
			</div>
			<div className="flex-1 space-y-3 overflow-y-auto p-4">
				{selectedShifts.map((shift) => (
					<HistoryShiftCard key={shift.key} shift={shift} />
				))}
			</div>
		</>
	) : (
		<div className="flex flex-1 items-center justify-center p-8 text-center text-muted-foreground">
			<div>
				<CalendarDays className="mx-auto mb-3 h-10 w-10 opacity-50" />
				<p className="text-sm">Select a cell to see who was on shift</p>
			</div>
		</div>
	);

	// The grid needs ~120px per shift type; never let the details panel push
	// columns out of view
	const gridMinWidth = Math.max(500, 96 + grid.columns.length * 120);

	const dayControls = (
		<div className="flex flex-wrap items-center gap-2">
			{!isToday && (
				<Button variant="ghost" size="sm" onClick={() => changeDay(today())}>
					Today
				</Button>
			)}
			<Button
				variant="outline"
				size="icon"
				aria-label="Previous day"
				onClick={() => changeDay(day.subtract(1, "day"))}
			>
				<ChevronLeft className="h-4 w-4" />
			</Button>
			<Popover open={pickerOpen} onOpenChange={setPickerOpen}>
				<PopoverTrigger asChild>
					<Button
						variant="outline"
						className="min-w-44 justify-start font-normal"
					>
						<CalendarIcon className="h-4 w-4" />
						{day.format("ddd, MMM D, YYYY")}
					</Button>
				</PopoverTrigger>
				<PopoverContent className="w-auto p-0" align="end">
					{/* The calendar works in browser-local dates; convert to and from
					    the app time zone by calendar day */}
					<Calendar
						mode="single"
						selected={new Date(day.year(), day.month(), day.date())}
						defaultMonth={new Date(day.year(), day.month(), 1)}
						onSelect={(date) => {
							if (!date) return;
							changeDay(
								dayjs.tz(
									`${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`,
									"YYYY-M-D",
									getAppTimezone(),
								),
							);
							setPickerOpen(false);
						}}
					/>
				</PopoverContent>
			</Popover>
			<Button
				variant="outline"
				size="icon"
				aria-label="Next day"
				onClick={() => changeDay(day.add(1, "day"))}
			>
				<ChevronRight className="h-4 w-4" />
			</Button>
		</div>
	);

	return (
		<Page>
			<PageHeader>
				<div className="min-w-0">
					<PageTitle>Shift History</PageTitle>
					<PageDescription>
						{data?.period.name && `${data.period.name} • `}
						{day.format("dddd, MMMM D, YYYY")}
						{exception &&
							` • ${exception.name} (${formatExceptionRange(exception)})`}
					</PageDescription>
				</div>
				{dayControls}
			</PageHeader>

			<PageContent>
				{isMobile ? (
					// Phones: the grid, with details stacked underneath
					<div className="space-y-4">
						<div className="flex h-[70vh] flex-col overflow-hidden rounded-lg border">
							{gridPane}
						</div>
						<div className="flex h-[70vh] flex-col overflow-hidden rounded-lg border bg-card">
							{detailsPane}
						</div>
					</div>
				) : (
					// Fills the rest of the window; drag the handle to resize the
					// details panel
					<div className="h-[calc(100vh-11rem)] min-h-[480px] overflow-hidden rounded-lg border">
						<ResizablePanelGroup orientation="horizontal">
							<ResizablePanel minSize={gridMinWidth}>
								<div className="flex h-full flex-col overflow-hidden">
									{gridPane}
								</div>
							</ResizablePanel>
							<ResizableHandle withHandle />
							<ResizablePanel defaultSize={380} minSize={280} maxSize={900}>
								<div className="flex h-full flex-col overflow-hidden bg-card">
									{detailsPane}
								</div>
							</ResizablePanel>
						</ResizablePanelGroup>
					</div>
				)}
			</PageContent>
		</Page>
	);
}
