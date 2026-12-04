import {
	CheckCircleIcon,
	ClockIcon,
	GaugeIcon,
	StickyNoteIcon,
	UserIcon,
} from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/components/ui/collapsible";

type BadgeVariant = ComponentProps<typeof Badge>["variant"];

type StatusStyle = { label: string; variant: BadgeVariant };

type StatusHistoryEntry = {
	id: number;
	newStatus: string;
	notes: string | null;
	createdAt: Date | string;
	changedBy: { name: string } | null;
};

type ChangeEntry = {
	id: number;
	field: "handler" | "internalNotes" | "resolutionNotes" | "level";
	previousValue: string | null;
	newValue: string | null;
	createdAt: Date | string;
	changedBy: { name: string } | null;
};

type TicketActivityProps = {
	statusHistory: StatusHistoryEntry[];
	changes: ChangeEntry[];
	statusStyles: Record<string, StatusStyle>;
};

type ActivityItem =
	| { kind: "status"; key: string; at: Date; entry: StatusHistoryEntry }
	| { kind: "change"; key: string; at: Date; entry: ChangeEntry };

const NOTE_LABELS = {
	internalNotes: "internal notes",
	resolutionNotes: "resolution notes",
} as const;

function describeLevel(previous: string | null, next: string | null) {
	if (next === null) return `Level cleared (was ${previous ?? "unknown"})`;
	if (previous === null) return `Level set to ${next}`;
	return `Level changed from ${previous} to ${next}`;
}

/** Merged, newest-first timeline of status changes and other ticket edits. */
export function TicketActivity({
	statusHistory,
	changes,
	statusStyles,
}: TicketActivityProps) {
	const items: ActivityItem[] = [
		...statusHistory.map(
			(entry): ActivityItem => ({
				kind: "status",
				key: `status-${entry.id}`,
				at: new Date(entry.createdAt),
				entry,
			}),
		),
		...changes.map(
			(entry): ActivityItem => ({
				kind: "change",
				key: `change-${entry.id}`,
				at: new Date(entry.createdAt),
				entry,
			}),
		),
	].sort((a, b) => b.at.getTime() - a.at.getTime());

	return (
		<div className="space-y-4">
			{items.map((item) =>
				item.kind === "status" ? (
					<StatusRow
						key={item.key}
						entry={item.entry}
						at={item.at}
						style={statusStyles[item.entry.newStatus] ?? statusStyles.pending}
					/>
				) : (
					<ChangeRow key={item.key} entry={item.entry} at={item.at} />
				),
			)}
		</div>
	);
}

function Row({ icon, children }: { icon: ReactNode; children: ReactNode }) {
	return (
		<div className="flex items-start gap-4 pb-4 border-b last:border-b-0 last:pb-0">
			<div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted">
				{icon}
			</div>
			<div className="flex-1 min-w-0">{children}</div>
		</div>
	);
}

function StatusRow({
	entry,
	at,
	style,
}: {
	entry: StatusHistoryEntry;
	at: Date;
	style: StatusStyle;
}) {
	const done = entry.newStatus === "resolved" || entry.newStatus === "closed";
	return (
		<Row
			icon={
				done ? (
					<CheckCircleIcon className="h-4 w-4 text-green-500" />
				) : (
					<ClockIcon className="h-4 w-4 text-muted-foreground" />
				)
			}
		>
			<div className="flex flex-wrap items-center gap-2">
				<span className="text-sm">Status changed to</span>
				<Badge variant={style.variant}>{style.label}</Badge>
				<span className="text-sm text-muted-foreground">
					{at.toLocaleString()}
				</span>
			</div>
			<p className="mt-1 text-sm text-muted-foreground">
				Changed by {entry.changedBy?.name ?? "System"}
			</p>
			{entry.notes && <p className="mt-1 text-sm break-words">{entry.notes}</p>}
		</Row>
	);
}

function ChangeRow({ entry, at }: { entry: ChangeEntry; at: Date }) {
	const isNotes =
		entry.field === "internalNotes" || entry.field === "resolutionNotes";
	return (
		<Row
			icon={
				isNotes ? (
					<StickyNoteIcon className="h-4 w-4 text-muted-foreground" />
				) : entry.field === "level" ? (
					<GaugeIcon className="h-4 w-4 text-muted-foreground" />
				) : (
					<UserIcon className="h-4 w-4 text-muted-foreground" />
				)
			}
		>
			<div className="flex flex-wrap items-center gap-2">
				<span className="text-sm break-words">
					{entry.field === "handler"
						? describeAssignment(entry.previousValue, entry.newValue)
						: entry.field === "level"
							? describeLevel(entry.previousValue, entry.newValue)
							: `Updated ${NOTE_LABELS[entry.field]}`}
				</span>
				<span className="text-sm text-muted-foreground">
					{at.toLocaleString()}
				</span>
			</div>
			<p className="mt-1 text-sm text-muted-foreground">
				Changed by {entry.changedBy?.name ?? "System"}
			</p>
			{isNotes && (
				<NoteDiff previous={entry.previousValue} next={entry.newValue} />
			)}
		</Row>
	);
}

function describeAssignment(previous: string | null, next: string | null) {
	if (!next) return `Unassigned (was ${previous ?? "unknown"})`;
	if (!previous) return `Assigned to ${next}`;
	return `Reassigned from ${previous} to ${next}`;
}

function NoteDiff({
	previous,
	next,
}: {
	previous: string | null;
	next: string | null;
}) {
	return (
		<Collapsible>
			<CollapsibleTrigger className="mt-1 text-sm text-primary hover:underline">
				Show changes
			</CollapsibleTrigger>
			<CollapsibleContent className="mt-2 space-y-2">
				<NoteBlock label="Before" value={previous} />
				<NoteBlock label="After" value={next} />
			</CollapsibleContent>
		</Collapsible>
	);
}

function NoteBlock({ label, value }: { label: string; value: string | null }) {
	return (
		<div className="rounded-md border p-2">
			<span className="text-xs font-medium text-muted-foreground block">
				{label}
			</span>
			{value ? (
				<p className="mt-1 text-sm whitespace-pre-wrap break-words">{value}</p>
			) : (
				<p className="mt-1 text-sm text-muted-foreground">(empty)</p>
			)}
		</div>
	);
}
