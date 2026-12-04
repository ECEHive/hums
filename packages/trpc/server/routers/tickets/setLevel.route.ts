import { prisma } from "@ecehive/prisma";
import { TRPCError } from "@trpc/server";
import { z } from "zod";

export const ZSetTicketLevelSchema = z.object({
	id: z.string().uuid(),
	// null clears the level
	level: z.number().int().min(0).max(2).nullable(),
});

export async function setTicketLevelHandler({
	input,
}: {
	input: z.infer<typeof ZSetTicketLevelSchema>;
}) {
	const ticket = await prisma.ticket.findUnique({
		where: { id: input.id },
		select: { ticketType: { select: { usesLevel: true } } },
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
		data: { level: input.level },
		select: { id: true, level: true },
	});
}
