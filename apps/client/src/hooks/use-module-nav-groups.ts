import { trpc } from "@ecehive/trpc/client";
import { useQuery } from "@tanstack/react-query";
import { TagIcon } from "lucide-react";
import { useMemo } from "react";
import { useCurrentUser } from "@/auth/AuthProvider";
import type { AppModule, NavGroup } from "@/components/navigation/nav-config";
import { checkPermissions } from "@/lib/permissions";

function formatTypeName(name: string) {
	return name
		.split("-")
		.map((word) => word.charAt(0).toUpperCase() + word.slice(1))
		.join(" ");
}

/**
 * Navigation groups for a module, including dynamic entries that depend on data.
 * Currently the Tickets module gets one sidebar entry per active ticket type.
 */
export function useModuleNavGroups(
	module: AppModule | null | undefined,
): NavGroup[] {
	const user = useCurrentUser();
	const showTicketTypes =
		module?.id === "tickets" && checkPermissions(user, ["tickets.view"]);

	// Shares its cache key with the ticket types admin page so edits there refresh the sidebar
	const { data: ticketTypes } = useQuery({
		queryKey: ["ticket-types-all"],
		queryFn: async () => {
			return await trpc.tickets.types.list.query({ activeOnly: false });
		},
		enabled: showTicketTypes,
		staleTime: 60_000,
	});

	return useMemo(() => {
		const groups = module?.groups ?? [];
		const activeTypes = (ticketTypes ?? []).filter((type) => type.isActive);
		if (!showTicketTypes || activeTypes.length === 0) return groups;

		return [
			...groups,
			{
				name: "Tickets by Type",
				items: activeTypes.map((type) => ({
					title: formatTypeName(type.name),
					url: "/app/tickets/admin",
					search: { type: String(type.id) },
					icon: TagIcon,
					permissions: ["tickets.view"],
					description: `Tickets of type ${formatTypeName(type.name)}`,
				})),
			},
		];
	}, [module, showTicketTypes, ticketTypes]);
}
