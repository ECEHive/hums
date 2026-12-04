import { type Prisma, prisma } from "@ecehive/prisma";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { TicketFieldsSchema } from "./schemas";

export const ZSearchUsersSchema = z.object({
	ticketTypeId: z.number().int(),
	search: z.string().trim().min(2).max(100),
});

const MAX_RESULTS = 10;

// Only these roles are surfaced next to search results; other role names are not exposed
const DISPLAY_ROLES = [
	"Master Peer Instructor",
	"Peer Instructor",
	"Staff",
	"Executive Board",
];

export async function searchUsersHandler({
	input,
}: {
	input: z.infer<typeof ZSearchUsersSchema>;
}) {
	// Only usable on behalf of an active ticket type that actually has a user field
	const ticketType = await prisma.ticketType.findUnique({
		where: { id: input.ticketTypeId },
		select: { isActive: true, fieldSchema: true },
	});
	const fieldSchema = TicketFieldsSchema.safeParse(ticketType?.fieldSchema);
	if (
		!ticketType?.isActive ||
		!fieldSchema.success ||
		!fieldSchema.data.fields.some((field) => field.type === "user")
	) {
		throw new TRPCError({
			code: "FORBIDDEN",
			message: "This ticket type does not support user search",
		});
	}

	const where: Prisma.UserWhereInput = {
		OR: [
			{ name: { contains: input.search, mode: "insensitive" } },
			{ username: { contains: input.search, mode: "insensitive" } },
			{ email: { contains: input.search, mode: "insensitive" } },
		],
	};

	const users = await prisma.user.findMany({
		where,
		select: {
			id: true,
			name: true,
			username: true,
			email: true,
			roles: { select: { name: true } },
		},
		orderBy: { name: "asc" },
		take: MAX_RESULTS,
	});

	return {
		users: users.map(({ roles, ...user }) => ({
			...user,
			roles: DISPLAY_ROLES.filter((displayRole) =>
				roles.some(
					(role) => role.name.toLowerCase() === displayRole.toLowerCase(),
				),
			),
		})),
	};
}
