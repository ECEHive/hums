import type { VisibilityState } from "@tanstack/react-table";
import { Columns3Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface ColumnsButtonProps {
	/** Columns people can show or hide. Leave out any that should always show. */
	columns: { id: string; label: string }[];
	/** Columns are shown unless set to false */
	visibility: VisibilityState;
	onVisibilityChange: (
		update: (previous: VisibilityState) => VisibilityState,
	) => void;
}

/**
 * Button with a menu for choosing which table columns to show
 *
 * @example
 * ```tsx
 * // Remembers each person's choice in their browser
 * const [visibility, setVisibility] = useLocalStorage<VisibilityState>(
 *   "my-table-visible-columns",
 *   {},
 * );
 *
 * <ColumnsButton
 *   columns={[{ id: "email", label: "Email" }]}
 *   visibility={visibility}
 *   onVisibilityChange={setVisibility}
 * />
 * ```
 */
export function ColumnsButton({
	columns,
	visibility,
	onVisibilityChange,
}: ColumnsButtonProps) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button variant="outline" className="gap-2">
					<Columns3Icon className="size-4" />
					Columns
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="min-w-44">
				<DropdownMenuLabel>Show columns</DropdownMenuLabel>
				<DropdownMenuSeparator />
				{columns.map((column) => (
					<DropdownMenuCheckboxItem
						key={column.id}
						checked={visibility[column.id] !== false}
						// Keep the menu open so several columns can be toggled
						onSelect={(e) => e.preventDefault()}
						onCheckedChange={(checked) =>
							onVisibilityChange((prev) => ({
								...prev,
								[column.id]: checked === true,
							}))
						}
					>
						{column.label}
					</DropdownMenuCheckboxItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
