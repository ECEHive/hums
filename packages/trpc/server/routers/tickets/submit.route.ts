import { queueEmail } from "@ecehive/email";
import { env } from "@ecehive/env";
import type { TicketSendable } from "@ecehive/features/src/webhookEndpoints/send";
import { sendTickets } from "@ecehive/features/src/webhookEndpoints/send";
import { prisma } from "@ecehive/prisma";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import type { Context } from "../../context";
import {
	TicketFieldsSchema,
	type UserFieldValue,
	validateTicketDataDynamic,
} from "./schemas";

export const ZSubmitTicketSchema = z.object({
	ticketTypeId: z.number().int(),
	data: z.record(z.string(), z.unknown()),
	// For anonymous submissions
	submitterEmail: z.string().email().optional(),
	submitterName: z.string().max(200).optional(),
	anonymous: z.boolean(),
});

export async function submitTicketHandler({
	ctx,
	input,
}: {
	ctx: Context;
	input: z.infer<typeof ZSubmitTicketSchema>;
}) {
	// Get the ticket type
	const ticketType = await prisma.ticketType.findUnique({
		where: { id: input.ticketTypeId },
	});

	if (!ticketType) {
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "Ticket type not found",
		});
	}

	if (!ticketType.isActive) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "This ticket type is no longer accepting submissions",
		});
	}

	// Check authentication requirement
	if (ticketType.requiresAuth && !ctx.userId) {
		throw new TRPCError({
			code: "UNAUTHORIZED",
			message: "This ticket type requires authentication",
		});
	}

	// Parse and validate the field schema from the ticket type
	let fieldSchema = null;
	if (ticketType.fieldSchema && typeof ticketType.fieldSchema === "object") {
		const parseResult = TicketFieldsSchema.safeParse(ticketType.fieldSchema);
		if (parseResult.success) {
			fieldSchema = parseResult.data;
		}
	}

	// Validate the ticket data against the dynamic schema
	const validation = validateTicketDataDynamic(fieldSchema, input.data);
	if (!validation.success) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: `Invalid ticket data: ${validation.error}`,
		});
	}

	// Re-resolve user fields from the database so the stored snapshot can't be forged
	const ticketData = { ...validation.data };
	for (const field of fieldSchema?.fields ?? []) {
		if (field.type !== "user") continue;
		const selected = ticketData[field.id] as UserFieldValue | undefined;
		if (!selected) continue;

		const user = await prisma.user.findUnique({
			where: { id: selected.id },
			select: { id: true, name: true, email: true },
		});
		if (!user) {
			throw new TRPCError({
				code: "BAD_REQUEST",
				message: `Invalid ticket data: ${field.id}: User not found`,
			});
		}
		ticketData[field.id] = user;
	}

	// Get user info if authenticated
	console.log(input.anonymous);
	let submitter = null;
	if (!input.anonymous && ctx.userId) {
		submitter = await prisma.user.findUnique({
			where: { id: ctx.userId },
		});
	}

	// Create the ticket
	const ticket = await prisma.ticket.create({
		data: {
			ticketTypeId: input.ticketTypeId,
			data: ticketData as object,
			submitterId: (!input.anonymous ? ctx.userId : null) ?? null,
			submitterEmail: submitter?.email ?? input.submitterEmail ?? null,
			submitterName: submitter?.name ?? input.submitterName ?? null,
			status: "pending",
			statusHistory: {
				create: {
					previousStatus: null,
					newStatus: "pending",
					notes: "Ticket submitted",
					changedById: ctx.userId ?? null,
				},
			},
		},
		include: {
			ticketType: true,
			submitter: {
				select: {
					id: true,
					name: true,
					email: true,
				},
			},
		},
	});

	// Send confirmation email if we have an email address
	const recipientEmail = submitter?.email ?? input.submitterEmail;
	if (recipientEmail) {
		queueEmail({
			to: recipientEmail,
			template: "ticket-confirmation",
			data: {
				ticketId: ticket.id,
				ticketTypeName: ticketType.name,
				ticketTypeDescription: ticketType.description,
				submitterName: submitter?.name ?? input.submitterName ?? "there",
				ticketData,
				submittedAt: ticket.createdAt,
			},
		});
	}

	// Send to webhook endpoints that are configured to receive tickets
	const webhookData = Object.fromEntries(
		Object.entries(ticketData).map(([fieldId, value]) => {
			const field = fieldSchema?.fields.find(
				(candidate) => candidate.id === fieldId,
			);
			const displayValue =
				field?.type === "user"
					? `${(value as UserFieldValue).name} <${(value as UserFieldValue).email}>`
					: value;
			return [field?.label ?? fieldId, displayValue];
		}),
	);
	const ticketSendable: TicketSendable = {
		ticketTypeId: ticket.ticketTypeId,
		ticketTypeName: ticketType.name,
		ticketUrl: `${env.CLIENT_BASE_URL.replace(/\/$/, "").replace("http:", "https:")}/app/tickets/admin/${ticket.id}`,
		data: webhookData,
		submitterId: ticket.submitterId,
		submitterEmail: ticket.submitterEmail,
		submitterName: ticket.submitterName,
	};
	await sendTickets(ticketSendable);

	return {
		id: ticket.id,
		ticketType: ticket.ticketType,
		status: ticket.status,
		createdAt: ticket.createdAt,
	};
}
