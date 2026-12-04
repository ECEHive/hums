import { trpc } from "@ecehive/trpc/client";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import {
	AlertTriangleIcon,
	Loader2Icon,
	RefreshCcwIcon,
	SettingsIcon,
} from "lucide-react";
import React, { useEffect } from "react";
import { RequirePermissions, useCurrentUser } from "@/auth/AuthProvider";
import { MissingPermissions } from "@/components/guards/missing-permissions";
import {
	Page,
	PageActions,
	PageContent,
	PageHeader,
	PageTitle,
	TableContainer,
	TableSearchInput,
	TableToolbar,
} from "@/components/layout";
import {
	DataTable,
	FilterField,
	SearchInput,
	TableFilters,
	TablePaginationFooter,
} from "@/components/shared";
import { generateColumns, type Ticket } from "@/components/tickets/columns";
import { Button } from "@/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { clearAdminTicketsMemory } from "@/hooks/use-admin-tickets-memory";
import { usePaginationInfo } from "@/hooks/use-pagination-info";
import { usePersistedTableState } from "@/hooks/use-persisted-table-state";
import { checkPermissions, type RequiredPermissions } from "@/lib/permissions";

type AdminTicketsSearch = {
	/** Ticket type id to filter by (linked from the sidebar) */
	type?: number;
};

export const Route = createFileRoute("/app/tickets/admin/")({
	validateSearch: (search: Record<string, unknown>): AdminTicketsSearch => {
		const type = Number(search.type);
		return Number.isInteger(type) && type > 0 ? { type } : {};
	},
	component: () =>
		RequirePermissions({
			permissions,
			children: <AdminTicketsPage />,
			forbiddenFallback: <MissingPermissions />,
		}),
});

export const permissions = ["tickets.view"] as RequiredPermissions;

type AdminTicketsView = "all" | "mine";

type AdminTicketsFilters = {
	view: AdminTicketsView;
	status: string;
	assignment: string;
};

const DEFAULT_FILTERS: AdminTicketsFilters = {
	view: "all",
	status: "all",
	assignment: "all",
};

function AdminTicketsPage() {
	const authUser = useCurrentUser();
	const navigate = useNavigate({ from: "/app/tickets/admin/" });
	const { type: typeParam } = Route.useSearch();
	const canManageTicketTypes = checkPermissions(authUser, [
		"tickets.types.manage",
	]);
	// Clear the "memory" when visiting the tickets list page
	// This ensures clicking the sidebar will go to this page next time
	useEffect(() => {
		clearAdminTicketsMemory();
	}, []);

	const {
		page,
		setPage,
		pageSize,
		setPageSize,
		offset,
		search,
		setSearch,
		debouncedSearch,
		filters,
		setFilters,
		resetToFirstPage,
	} = usePersistedTableState<AdminTicketsFilters>({
		pageKey: "admin-tickets",
		defaultFilters: DEFAULT_FILTERS,
	});

	const view = filters?.view ?? "all";
	const statusFilter = filters?.status ?? "all";
	// The ticket type lives in the URL so the sidebar can link straight to it
	const typeFilter = typeParam ? String(typeParam) : "all";
	const setTypeFilter = (value: string) => {
		navigate({
			search: { type: value === "all" ? undefined : Number(value) },
			replace: true,
		});
	};
	const assignmentFilter = filters?.assignment ?? "all";

	// Fetch ticket types for filter dropdown
	const { data: ticketTypes } = useQuery({
		queryKey: ["ticket-types-all"],
		queryFn: async () => {
			return await trpc.tickets.types.list.query({ activeOnly: false });
		},
	});

	const queryParams = React.useMemo(() => {
		return {
			search:
				debouncedSearch.trim() === "" ? undefined : debouncedSearch.trim(),
			statuses:
				statusFilter === "all"
					? undefined
					: [
							statusFilter as
								| "pending"
								| "in_progress"
								| "resolved"
								| "closed"
								| "cancelled",
						],
			ticketTypeId: typeFilter === "all" ? undefined : Number(typeFilter),
			handlerId: view === "mine" ? authUser?.id : undefined,
			unassigned:
				view === "all" && assignmentFilter === "unassigned" ? true : undefined,
			limit: pageSize,
			offset,
		};
	}, [
		authUser?.id,
		view,
		debouncedSearch,
		statusFilter,
		typeFilter,
		assignmentFilter,
		pageSize,
		offset,
	]);

	const {
		data = { tickets: [], total: 0 },
		isLoading,
		isFetching,
		refetch,
	} = useQuery({
		queryKey: ["admin-tickets", queryParams],
		queryFn: async () => {
			return await trpc.tickets.list.query(queryParams);
		},
	});

	const columns = generateColumns({
		authUser,
		linkTo: "admin",
		showSubmitter: true,
		showHandler: view === "all",
	});
	const { totalPages } = usePaginationInfo({
		total: data.total,
		pageSize,
		offset,
		currentCount: data.tickets.length,
	});

	const activeFiltersCount =
		(statusFilter !== "all" ? 1 : 0) +
		(typeFilter !== "all" ? 1 : 0) +
		(view === "all" && assignmentFilter !== "all" ? 1 : 0);

	return (
		<Page>
			<PageHeader>
				<PageTitle>All Tickets</PageTitle>
				<PageActions>
					<Button
						variant="outline"
						onClick={() => refetch()}
						disabled={isFetching}
					>
						{isFetching ? (
							<Loader2Icon className="size-4 animate-spin" />
						) : (
							<RefreshCcwIcon className="size-4" />
						)}
					</Button>
					{canManageTicketTypes && (
						<Link to="/app/tickets/admin/types">
							<Button variant="outline">
								<SettingsIcon className="h-4 w-4 mr-2" />
								Manage Types
							</Button>
						</Link>
					)}
				</PageActions>
			</PageHeader>

			<PageContent>
				<Tabs
					value={view}
					onValueChange={(value) => {
						setFilters((prev) => ({
							...DEFAULT_FILTERS,
							...prev,
							view: value as AdminTicketsView,
						}));
						resetToFirstPage();
					}}
				>
					<TabsList>
						<TabsTrigger value="all">All Tickets</TabsTrigger>
						<TabsTrigger value="mine">Assigned To Me</TabsTrigger>
					</TabsList>
				</Tabs>

				<TableContainer>
					<TableToolbar>
						<TableSearchInput>
							<SearchInput
								placeholder="Search tickets..."
								value={search}
								onChange={(value) => {
									setSearch(value);
									resetToFirstPage();
								}}
							/>
						</TableSearchInput>
						<TableFilters
							activeFiltersCount={activeFiltersCount}
							hasActiveFilters={activeFiltersCount > 0}
							onReset={() => {
								// Keep the selected tab; only reset the filters
								setFilters({ ...DEFAULT_FILTERS, view });
								setTypeFilter("all");
								resetToFirstPage();
							}}
						>
							<FilterField
								label="Status"
								description="Filter tickets by their current status"
							>
								<Select
									value={statusFilter}
									onValueChange={(value) => {
										setFilters((prev) => ({
											...DEFAULT_FILTERS,
											...prev,
											status: value,
										}));
										resetToFirstPage();
									}}
								>
									<SelectTrigger>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="all">All Statuses</SelectItem>
										<SelectItem value="pending">Pending</SelectItem>
										<SelectItem value="in_progress">In Progress</SelectItem>
										<SelectItem value="resolved">Resolved</SelectItem>
										<SelectItem value="closed">Closed</SelectItem>
										<SelectItem value="cancelled">Cancelled</SelectItem>
									</SelectContent>
								</Select>
							</FilterField>

							<FilterField
								label="Ticket Type"
								description="Filter by ticket type"
							>
								<Select
									value={typeFilter}
									onValueChange={(value) => {
										setTypeFilter(value);
										resetToFirstPage();
									}}
								>
									<SelectTrigger>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="all">All Types</SelectItem>
										{ticketTypes?.map((type) => (
											<SelectItem key={type.id} value={type.id.toString()}>
												{type.name
													.split("-")
													.map(
														(word) =>
															word.charAt(0).toUpperCase() + word.slice(1),
													)
													.join(" ")}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</FilterField>

							{view === "all" && (
								<FilterField
									label="Assignment"
									description="Filter by assignment status"
								>
									<Select
										value={assignmentFilter}
										onValueChange={(value) => {
											setFilters((prev) => ({
												...DEFAULT_FILTERS,
												...prev,
												assignment: value,
											}));
											resetToFirstPage();
										}}
									>
										<SelectTrigger>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											<SelectItem value="all">All</SelectItem>
											<SelectItem value="unassigned">Unassigned</SelectItem>
										</SelectContent>
									</Select>
								</FilterField>
							)}
						</TableFilters>
					</TableToolbar>

					<DataTable
						columns={columns}
						data={data.tickets as Ticket[]}
						isLoading={isLoading}
						emptyMessage={
							view === "mine"
								? "No tickets assigned to you"
								: "No tickets found"
						}
						emptyDescription={
							view === "mine"
								? "Tickets assigned to you will show up here"
								: "Try adjusting your search or filters"
						}
						emptyIcon={<AlertTriangleIcon className="size-8" />}
					/>

					<TablePaginationFooter
						page={page}
						totalPages={totalPages}
						onPageChange={setPage}
						offset={offset}
						currentCount={data.tickets.length}
						total={data.total}
						itemName="tickets"
						pageSize={pageSize}
						onPageSizeChange={(size) => {
							setPageSize(size);
							resetToFirstPage();
						}}
					/>
				</TableContainer>
			</PageContent>
		</Page>
	);
}
