import { prisma } from "@ecehive/prisma";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import type { TProtectedProcedureContext } from "../../trpc";
import { TicketFieldsSchema } from "./schemas";

export const ZGetTicketSchema = z.object({
	id: z.string().uuid(),
});

export async function getTicketHandler({
	input,
}: {
	input: z.infer<typeof ZGetTicketSchema>;
}) {
	const ticket = await prisma.ticket.findUnique({
		where: { id: input.id },
		include: {
			ticketType: true,
			submitter: {
				select: {
					id: true,
					name: true,
					email: true,
					username: true,
				},
			},
			handler: {
				select: {
					id: true,
					name: true,
					email: true,
					username: true,
				},
			},
			statusHistory: {
				include: {
					changedBy: {
						select: {
							id: true,
							name: true,
							email: true,
						},
					},
				},
				orderBy: { createdAt: "desc" },
			},
		},
	});

	if (!ticket) {
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "Ticket not found",
		});
	}

	return { ...ticket, data: await attachUserRoles(ticket) };
}

/**
 * Adds each selected user's current role names to the ticket's user fields so
 * admins can see who they're dealing with. Only used by the admin view.
 */
async function attachUserRoles(ticket: {
	data: unknown;
	ticketType: { fieldSchema: unknown };
}) {
	const data = ticket.data as Record<string, unknown> | null;
	const fieldSchema = TicketFieldsSchema.safeParse(
		ticket.ticketType.fieldSchema,
	);
	if (!data || typeof data !== "object" || !fieldSchema.success) return data;

	const userFieldIds = fieldSchema.data.fields
		.filter((field) => field.type === "user")
		.map((field) => field.id);
	const userIds = userFieldIds
		.map((id) => (data[id] as { id?: number } | undefined)?.id)
		.filter((id): id is number => typeof id === "number");
	if (userIds.length === 0) return data;

	const users = await prisma.user.findMany({
		where: { id: { in: userIds } },
		select: {
			id: true,
			roles: { select: { name: true }, orderBy: { name: "asc" } },
		},
	});
	const rolesById = new Map(
		users.map((user) => [user.id, user.roles.map((role) => role.name)]),
	);

	const enriched = { ...data };
	for (const id of userFieldIds) {
		const selected = data[id] as { id?: number } | undefined;
		if (selected && typeof selected.id === "number") {
			enriched[id] = { ...selected, roles: rolesById.get(selected.id) ?? [] };
		}
	}
	return enriched;
}

export const ZGetMyTicketSchema = z.object({
	id: z.string().uuid(),
});

export async function getMyTicketHandler({
	ctx,
	input,
}: {
	ctx: TProtectedProcedureContext;
	input: z.infer<typeof ZGetMyTicketSchema>;
}) {
	const ticket = await prisma.ticket.findFirst({
		where: {
			id: input.id,
			submitterId: ctx.user.id,
		},
		include: {
			ticketType: true,
			handler: {
				select: {
					id: true,
					name: true,
					email: true,
				},
			},
			statusHistory: {
				include: {
					changedBy: {
						select: {
							id: true,
							name: true,
						},
					},
				},
				orderBy: { createdAt: "desc" },
			},
		},
	});

	if (!ticket) {
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "Ticket not found",
		});
	}

	return ticket;
}
