import { trpc } from "@ecehive/trpc/client";
import { useQuery } from "@tanstack/react-query";
import * as React from "react";
import {
	SearchableSelect,
	type SelectOption,
} from "@/components/ui/searchable-select";
import { useDebounce } from "@/lib/debounce";

export type UserSnapshot = { id: number; name: string; email: string };

type UserSelectProps = {
	ticketTypeId: number;
	value?: UserSnapshot | null;
	onChange: (user: UserSnapshot | null) => void;
	placeholder?: string;
};

export function UserSelect({
	ticketTypeId,
	value,
	onChange,
	placeholder = "Select user...",
}: UserSelectProps) {
	const [query, setQuery] = React.useState("");
	const [pickedRoles, setPickedRoles] = React.useState<string[]>([]);
	const debounced = useDebounce(query, 250);

	const search = debounced.trim();
	const canSearch = search.length >= 2;

	const { data = { users: [] }, isLoading } = useQuery({
		queryKey: ["tickets", "searchUsers", ticketTypeId, search],
		queryFn: async () => {
			return await trpc.tickets.searchUsers.query({ ticketTypeId, search });
		},
		enabled: canSearch,
		retry: false,
	});

	const options: SelectOption<number>[] = React.useMemo(
		() =>
			(canSearch ? data.users : []).map((u) => ({
				id: u.id,
				label: u.name,
				description: `${u.username} · ${u.email}`,
				keywords: [u.username, u.email],
				badges: u.roles,
			})),
		[data.users, canSearch],
	);

	const selectedOption: SelectOption<number> | null = value
		? {
				id: value.id,
				label: value.name,
				description: value.email,
				badges: pickedRoles,
			}
		: null;

	const handleChange = React.useCallback(
		(option: SelectOption<number> | null) => {
			if (!option) {
				setPickedRoles([]);
				onChange(null);
				return;
			}
			const user = data.users.find((u) => u.id === option.id);
			setPickedRoles(user?.roles ?? []);
			onChange(
				user ? { id: user.id, name: user.name, email: user.email } : null,
			);
		},
		[data.users, onChange],
	);

	return (
		<SearchableSelect
			value={selectedOption}
			onChange={handleChange}
			options={options}
			placeholder={placeholder}
			searchPlaceholder="Search by name, username, or email..."
			emptyMessage={
				canSearch ? "No users found." : "Type at least 2 characters to search."
			}
			isLoading={canSearch && isLoading}
			searchValue={query}
			onSearchChange={setQuery}
			popoverWidth="w-[360px]"
		/>
	);
}
