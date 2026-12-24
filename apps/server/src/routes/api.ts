import { restApiRoute } from "@ecehive/rest";
import { appRouter, createContext } from "@ecehive/trpc/server";
import { fastifyTRPCPlugin } from "@trpc/server/adapters/fastify";
import type { FastifyPluginAsync } from "fastify";
import { brandingRoute } from "./branding";
import { configRoute } from "./config";
import { filesRoute } from "./files";
import { icalRoute } from "./ical";
import { inventoryImagesRoute } from "./inventory-images";

export const apiRoute: FastifyPluginAsync = async (fastify) => {
	fastify.get("/", async () => {
		// TODO: Add useful info here
		return {
			name: "API",
			status: "ok",
		};
	});

	fastify.register(configRoute, {
		prefix: "/config",
	});

	fastify.register(brandingRoute, {
		prefix: "/branding",
	});

	fastify.register(icalRoute, {
		prefix: "/ical",
	});

	fastify.register(filesRoute, {
		prefix: "/files",
	});

	fastify.register(inventoryImagesRoute, {
		prefix: "/inventory",
	});

	fastify.get("/trpc", async () => {
		// TODO: Add useful info here
		return {
			name: "TRPC",
			status: "ok",
		};
	});

	fastify.register(fastifyTRPCPlugin, {
		prefix: "/trpc",
		trpcOptions: {
			router: appRouter,
			createContext,
			onError() {},
		},
	});

	fastify.register(restApiRoute, {
		prefix: "/rest",
	});
};
