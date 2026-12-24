import {
	ConfigRegistry,
	createAuditLogger,
	REDACTED_PLACEHOLDER,
} from "@ecehive/features";
import { getLogger } from "@ecehive/logger";
import type { Prisma } from "@ecehive/prisma";
import { prisma } from "@ecehive/prisma";
import {
	type inferProcedureBuilderResolverOptions,
	initTRPC,
	TRPCError,
} from "@trpc/server";
import superjson from "superjson";
import type { Context } from "./context";
import { getClientIp } from "./utils/getClientIp";

const logger = getLogger("trpc");

const t = initTRPC.context<Context>().create({
	transformer: superjson,
	// Under nginx's 60s proxy_read_timeout; an idle stream that gets dropped
	// reconnects, and every reconnect refetches the registration list
	sse: { ping: { enabled: true, intervalMs: 20_000 } },
});

export const router = t.router;
export const publicProcedure = t.procedure;
export const createCallerFactory = t.createCallerFactory;

function sanitizeMetadata(value: unknown): unknown {
	try {
		return JSON.parse(
			JSON.stringify(value ?? null, (_, candidate) => {
				return typeof candidate === "bigint" ? Number(candidate) : candidate;
			}),
		);
	} catch {
		return null;
	}
}

function redactSecretConfigValue(key: unknown, value: unknown): unknown {
	return typeof key === "string" && ConfigRegistry.isSensitive(key)
		? REDACTED_PLACEHOLDER
		: value;
}

// Keeps config secrets (e.g. storage keys, Slack signing secret) and bulky
// read-only inputs out of the audit log.
const auditInputRedactors: Record<string, (input: unknown) => unknown> = {
	"inventory.items.lookupBySkus": (input) => ({
		skuCount: ((input as { skus?: unknown[] })?.skus ?? []).length,
	}),
	"config.setValue": (input) => {
		const { key, value, ...rest } = (input ?? {}) as Record<string, unknown>;
		return { ...rest, key, value: redactSecretConfigValue(key, value) };
	},
	"config.setMany": (input) => {
		const { values, ...rest } = (input ?? {}) as {
			values?: Record<string, unknown>;
		};
		return {
			...rest,
			values: Object.fromEntries(
				Object.entries(values ?? {}).map(([key, value]) => [
					key,
					redactSecretConfigValue(key, value),
				]),
			),
		};
	},
};

const auditMiddleware = t.middleware(async (opts) => {
	const rawInput =
		typeof opts.getRawInput === "function"
			? await opts.getRawInput()
			: (opts as { rawInput?: unknown }).rawInput;
	const result = await opts.next();

	if (opts.type === "mutation" && opts.ctx.audit) {
		const input = rawInput ?? opts.input ?? null;
		const redact = auditInputRedactors[opts.path];
		const metadataPayload = sanitizeMetadata({
			input: redact ? redact(input) : input,
		}) as Prisma.JsonValue;
		const auditMeta = (opts.meta as { auditAction?: string } | undefined)
			?.auditAction;
		await opts.ctx.audit.log({
			action: auditMeta ?? opts.path,
			metadata: metadataPayload,
		});
	}

	return result;
});

/**
 * A procedure that requires the user to be authenticated.
 */
export const protectedProcedure = t.procedure
	.use(async (opts) => {
		if (!opts.ctx.userId) {
			throw new TRPCError({
				code: "UNAUTHORIZED",
				message: "Not authorized, please login",
			});
		}

		const user = await prisma.user.findUnique({
			where: { id: opts.ctx.userId },
		});

		if (!user) {
			logger.error("User not found for authenticated session", {
				userId: opts.ctx.userId,
			});
			throw new TRPCError({
				code: "INTERNAL_SERVER_ERROR",
				message: "User not found",
			});
		}

		const audit = createAuditLogger({
			userId: user.id,
			impersonatedById: opts.ctx.impersonatedById ?? null,
			source: "trpc",
		});

		return opts.next({
			ctx: {
				...opts.ctx,
				user,
				audit,
			},
		});
	})
	.use(auditMiddleware);

export type TProtectedProcedureContext = inferProcedureBuilderResolverOptions<
	typeof protectedProcedure
>["ctx"];

/**
 * Produce a procedure that checks for a specific permission before allowing access.
 * @param permissionName The name of the permission to check for.
 * @returns A procedure that checks for the specified permission.
 */
export const permissionProtectedProcedure = (permissionName: string) =>
	protectedProcedure.use(async (opts) => {
		// System users bypass permission checks
		if (opts.ctx.user.isSystemUser) {
			return opts.next();
		}

		// Check if the user has the required permission using Prisma's implicit many-to-many
		const permission = await prisma.permission.findFirst({
			where: {
				name: permissionName,
				roles: {
					some: {
						users: {
							some: {
								id: opts.ctx.user.id,
							},
						},
					},
				},
			},
		});

		// If no permission found, throw an error
		if (!permission) {
			throw new TRPCError({
				code: "FORBIDDEN",
				message: "You do not have permission to perform this action",
			});
		}

		return opts.next();
	});

export type TPermissionProtectedProcedureContext =
	inferProcedureBuilderResolverOptions<
		ReturnType<typeof permissionProtectedProcedure>
	>["ctx"];

/**
 * A procedure that requires the request to come from a registered device IP address.
 * Checks for kiosk access permission.
 */
export const kioskProtectedProcedure = t.procedure.use(async (opts) => {
	// Get the client IP address from the request
	const ip = getClientIp(opts.ctx.req);

	// Check if this IP is registered as an active device with kiosk access
	const device = await prisma.device.findFirst({
		where: {
			ipAddress: ip,
			isActive: true,
			hasKioskAccess: true,
		},
	});

	if (!device) {
		throw new TRPCError({
			code: "FORBIDDEN",
			message: `Access denied. IP address ${ip} is not registered as a device with kiosk access.`,
		});
	}

	return opts.next({
		ctx: {
			...opts.ctx,
			device,
		},
	});
});

/**
 * A procedure that requires the request to come from a registered device IP address.
 * Checks for inventory access permission.
 */
export const inventoryProtectedProcedure = t.procedure.use(async (opts) => {
	// Get the client IP address from the request
	const ip = getClientIp(opts.ctx.req);

	// Check if this IP is registered as an active device with inventory access
	const device = await prisma.device.findFirst({
		where: {
			ipAddress: ip,
			isActive: true,
			hasInventoryAccess: true,
		},
	});

	if (!device) {
		throw new TRPCError({
			code: "FORBIDDEN",
			message: `Access denied. IP address ${ip} is not registered as a device with inventory access.`,
		});
	}

	return opts.next({
		ctx: {
			...opts.ctx,
			device,
		},
	});
});

export type TInventoryProtectedProcedureContext =
	inferProcedureBuilderResolverOptions<
		typeof inventoryProtectedProcedure
	>["ctx"];

export type TKioskProtectedProcedureContext =
	inferProcedureBuilderResolverOptions<typeof kioskProtectedProcedure>["ctx"];

/**
 * Include definition for device with control points
 * Provider config is excluded from context to prevent accidental exposure
 * Control operations should fetch the full provider config when needed
 */
const deviceWithControlPointsInclude = {
	controlPoints: {
		select: {
			id: true,
			name: true,
			description: true,
			location: true,
			controlClass: true,
			currentState: true,
			isActive: true,
			canControlOnline: true,
			providerId: true,
			providerConfig: true,
			provider: {
				select: {
					id: true,
					name: true,
					providerType: true,
					// Config is intentionally excluded - contains credentials
					// Fetch it separately in control operations when needed
					isActive: true,
				},
			},
			authorizedRoles: { select: { id: true } },
			trainedRole: { select: { id: true, name: true } },
			trainerRole: { select: { id: true, name: true } },
			authorizedUsers: { select: { id: true } },
		},
	},
} satisfies Prisma.DeviceInclude;

export type DeviceWithControlPoints = Prisma.DeviceGetPayload<{
	include: typeof deviceWithControlPointsInclude;
}>;

/**
 * A procedure that requires the request to come from a registered device with control access.
 * Includes the device's control points in the context.
 */
export const controlProtectedProcedure = t.procedure.use(async (opts) => {
	// Get the client IP address from the request
	const ip = getClientIp(opts.ctx.req);

	// Check if this IP is registered as an active device with control access
	const device = await prisma.device.findFirst({
		where: {
			ipAddress: ip,
			isActive: true,
			hasControlAccess: true,
		},
		include: deviceWithControlPointsInclude,
	});

	if (!device) {
		throw new TRPCError({
			code: "FORBIDDEN",
			message: `Access denied. IP address ${ip} is not registered as a device with control access.`,
		});
	}

	return opts.next({
		ctx: {
			...opts.ctx,
			device,
		},
	});
});

export type TControlProtectedProcedureContext =
	inferProcedureBuilderResolverOptions<typeof controlProtectedProcedure>["ctx"];

/**
 * A procedure that requires the request to come from a registered device with dashboard access.
 */
export const dashboardProtectedProcedure = t.procedure.use(async (opts) => {
	// Get the client IP address from the request
	const ip = getClientIp(opts.ctx.req);

	// Check if this IP is registered as an active device with dashboard access
	const device = await prisma.device.findFirst({
		where: {
			ipAddress: ip,
			isActive: true,
			hasDashboardAccess: true,
		},
	});

	if (!device) {
		throw new TRPCError({
			code: "FORBIDDEN",
			message: `Access denied. IP address ${ip} is not registered as a device with dashboard access.`,
		});
	}

	return opts.next({
		ctx: {
			...opts.ctx,
			device,
		},
	});
});

export type TDashboardProtectedProcedureContext =
	inferProcedureBuilderResolverOptions<
		typeof dashboardProtectedProcedure
	>["ctx"];
