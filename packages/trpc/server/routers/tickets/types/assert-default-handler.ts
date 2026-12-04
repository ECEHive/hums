import { prisma } from "@ecehive/prisma";
import { TRPCError } from "@trpc/server";

/** Throws unless the given user exists. A null/undefined id clears or leaves the default handler alone. */
export async function assertDefaultHandlerExists(
	defaultHandlerId: number | null | undefined,
) {
	if (defaultHandlerId == null) return;

	const user = await prisma.user.findUnique({
		where: { id: defaultHandlerId },
		select: { id: true },
	});
	if (!user) {
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "Default handler user not found",
		});
	}
}
