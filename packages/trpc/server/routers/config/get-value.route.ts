import {
	ConfigRegistry,
	ConfigService,
	REDACTED_PLACEHOLDER,
} from "@ecehive/features";
import type { z } from "zod";
import type { TPermissionProtectedProcedureContext } from "../../trpc";
import type { ZGetValueSchema } from "./schemas";

type GetValueInput = z.infer<typeof ZGetValueSchema>;

export async function getValueHandler({
	input,
}: {
	input: GetValueInput;
	ctx: TPermissionProtectedProcedureContext;
}): Promise<unknown> {
	const value = await ConfigService.get(input.key);
	if (ConfigRegistry.isSensitive(input.key)) {
		return typeof value === "string" && value.length > 0
			? REDACTED_PLACEHOLDER
			: "";
	}
	return value;
}
