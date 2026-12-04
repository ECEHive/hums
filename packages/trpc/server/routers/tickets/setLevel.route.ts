import { prisma } from "@ecehive/prisma";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import type { TPermissionProtectedProcedureContext } from "../../trpc";

export const ZSetTicketLevelSchema = z.object({
	id: z.string().uuid(),
	// null clears the level
	level: z.number().int().min(0).max(2).nullable(),
});

export async function setTicketLevelHandler({
	ctx,
	input,
}: {
	ctx: TPermissionProtectedProcedureContext;
	input: z.infer<typeof ZSetTicketLevelSchema>;
}) {
	const ticket = await prisma.ticket.findUnique({
		where: { id: input.id },
		select: { level: true, ticketType: { select: { usesLevel: true } } },
	});

	if (!ticket) {
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "Ticket not found",
		});
	}

	if (!ticket.ticketType.usesLevel) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "This ticket type does not use levels",
		});
	}

	return prisma.ticket.update({
		where: { id: input.id },
		data: {
			level: input.level,
			// Only log real changes
			...(ticket.level !== input.level && {
				changes: {
					create: {
						field: "level",
						previousValue: ticket.level?.toString() ?? null,
						newValue: input.level?.toString() ?? null,
						changedById: ctx.user.id,
					},
				},
			}),
		},
		select: { id: true, level: true },
	});
}
