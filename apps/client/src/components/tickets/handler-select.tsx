import { trpc } from "@ecehive/trpc/client";
import { useQuery } from "@tanstack/react-query";
import * as React from "react";
import {
	SearchableSelect,
	type SelectOption,
} from "@/components/ui/searchable-select";
import { useDebounce } from "@/lib/debounce";

type HandlerSelectProps = {
	/** Selected user id, or null for no handler */
	value: number | null;
	onChange: (userId: number | null) => void;
	placeholder?: string;
};

/** Searchable picker for choosing a staff member by id, resolving the name of an already-selected user. */
export function HandlerSelect({
	value,
	onChange,
	placeholder = "No default assignee",
}: HandlerSelectProps) {
	const [query, setQuery] = React.useState("");
	const debounced = useDebounce(query, 250);
	const [picked, setPicked] = React.useState<SelectOption<number> | null>(null);

	const { data = { users: [] }, isLoading } = useQuery({
		queryKey: ["handler-select", debounced],
		queryFn: async () => {
			return await trpc.users.list.query({
				search: debounced.trim() === "" ? undefined : debounced.trim(),
				limit: 25,
			});
		},
		retry: false,
	});

	const options: SelectOption<number>[] = React.useMemo(
		() =>
			data.users.map((u) => ({
				id: u.id,
				label: u.name,
				description: `${u.username} · ${u.email}`,
				keywords: [u.username, u.email],
			})),
		[data.users],
	);

	// An existing selection (e.g. when editing) only has an id, so look up its name
	const needsLookup = value !== null && picked?.id !== value;
	const { data: lookedUp } = useQuery({
		queryKey: ["handler-select-user", value],
		queryFn: async () => {
			return await trpc.users.get.query({ id: value as number });
		},
		enabled: needsLookup,
		retry: false,
	});

	let selected: SelectOption<number> | null = null;
	if (value !== null) {
		selected =
			picked?.id === value
				? picked
				: {
						id: value,
						label: lookedUp?.user?.name ?? `User #${value}`,
						description: lookedUp?.user?.email,
					};
	}

	return (
		<SearchableSelect
			value={selected}
			onChange={(option) => {
				setPicked(option);
				onChange(option ? option.id : null);
			}}
			options={options}
			placeholder={placeholder}
			searchPlaceholder="Search by name, username, or email..."
			emptyMessage="No users found."
			isLoading={isLoading}
			searchValue={query}
			onSearchChange={setQuery}
			popoverWidth="w-[360px]"
		/>
	);
}
