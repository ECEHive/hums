#!/usr/bin/env bun

/**
 * Dev-only Garage provisioning for the devcontainer. Idempotent.
 *
 * Assigns the node a layout role, creates the buckets and their keys, grants
 * each key access to its bucket only, and writes the keys into ConfigValue so
 * the server can use them without anyone touching the admin UI.
 *
 * Production Garage is set up by hand; see docs/file-storage.md.
 *
 * Env: GARAGE_ADMIN_URL, GARAGE_ADMIN_TOKEN, DATABASE_URL
 */

import { SQL } from "bun";

const ADMIN_URL = process.env.GARAGE_ADMIN_URL ?? "http://garage:3903";
const ADMIN_TOKEN = process.env.GARAGE_ADMIN_TOKEN;
const DATABASE_URL = process.env.DATABASE_URL;

if (!ADMIN_TOKEN || !DATABASE_URL) {
	console.error(
		"storage-init: GARAGE_ADMIN_TOKEN and DATABASE_URL are required",
	);
	process.exit(1);
}

const BUCKETS = [
	{
		bucket: "inventory-images",
		keyName: "hums-inventory",
		configPrefix: "storage.inventory",
	},
];

type ApiResult<T> = { status: number; data: T };

async function api<T>(
	method: "GET" | "POST",
	path: string,
	body?: unknown,
): Promise<ApiResult<T>> {
	const res = await fetch(`${ADMIN_URL}/v2/${path}`, {
		method,
		headers: {
			Authorization: `Bearer ${ADMIN_TOKEN}`,
			"Content-Type": "application/json",
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await res.text();
	if (!res.ok && res.status !== 404 && res.status !== 409) {
		throw new Error(`${method} ${path} -> ${res.status} ${text}`);
	}
	return { status: res.status, data: text ? JSON.parse(text) : null };
}

type ClusterStatus = { nodes: { id: string; role: unknown }[] };

async function waitForGarage(): Promise<ClusterStatus> {
	for (let attempt = 1; ; attempt++) {
		try {
			return (await api<ClusterStatus>("GET", "GetClusterStatus")).data;
		} catch (error) {
			if (attempt >= 30) throw error;
			await Bun.sleep(1000);
		}
	}
}

const changes: string[] = [];
const status = await waitForGarage();

const node = status.nodes[0];
if (!node) {
	throw new Error("storage-init: Garage reported no nodes");
}
if (!node.role) {
	const layout = await api<{ version: number }>("GET", "GetClusterLayout");
	await api("POST", "UpdateClusterLayout", {
		roles: [{ id: node.id, zone: "dc1", capacity: 10 * 1024 ** 3, tags: [] }],
	});
	await api("POST", "ApplyClusterLayout", {
		version: layout.data.version + 1,
	});
	changes.push(`layout v${layout.data.version + 1} applied`);
}

const sql = new SQL(DATABASE_URL);

async function getConfig(key: string): Promise<string | undefined> {
	const rows = await sql`SELECT value FROM "ConfigValue" WHERE key = ${key}`;
	return rows[0]?.value as string | undefined;
}

async function setConfig(key: string, value: string): Promise<void> {
	// to_jsonb(text) stores a JSON string; ${JSON.stringify(v)}::jsonb double-encodes.
	await sql`
		INSERT INTO "ConfigValue" (key, value, "updatedAt")
		VALUES (${key}, to_jsonb(${value}::text), now())
		ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = now()
	`;
}

try {
	await sql`SELECT 1 FROM "ConfigValue" LIMIT 1`;
} catch {
	console.error(
		'storage-init: table "ConfigValue" not found; run the Prisma migrations first',
	);
	process.exit(1);
}

type KeyInfo = {
	accessKeyId: string;
	secretAccessKey: string | null;
	buckets: { id: string; permissions: { read?: boolean; write?: boolean } }[];
};

for (const { bucket, keyName, configPrefix } of BUCKETS) {
	let bucketInfo = await api<{ id: string }>(
		"GET",
		`GetBucketInfo?globalAlias=${bucket}`,
	);
	if (bucketInfo.status === 404) {
		bucketInfo = await api("POST", "CreateBucket", { globalAlias: bucket });
		changes.push(`bucket ${bucket} created`);
	}
	const bucketId = bucketInfo.data.id;

	// Prefer the key already in config, then one with the expected name, so a
	// wiped database doesn't mint a new key every run.
	const configuredId = await getConfig(`${configPrefix}.accessKeyId`);
	let key = configuredId
		? await api<KeyInfo>(
				"GET",
				`GetKeyInfo?id=${encodeURIComponent(configuredId)}&showSecretKey=true`,
			)
		: null;
	if (!key || key.status === 404) {
		const keys = await api<{ id: string; name: string }[]>("GET", "ListKeys");
		const existing = keys.data.find((k) => k.name === keyName);
		if (existing) {
			key = await api<KeyInfo>(
				"GET",
				`GetKeyInfo?id=${existing.id}&showSecretKey=true`,
			);
		} else {
			key = await api<KeyInfo>("POST", "CreateKey", { name: keyName });
			changes.push(`key ${keyName} created`);
		}
	}

	const { accessKeyId, secretAccessKey } = key.data;
	if (!secretAccessKey) {
		throw new Error(
			`storage-init: Garage did not return a secret for ${keyName}`,
		);
	}
	const configuredSecret = await getConfig(`${configPrefix}.secretAccessKey`);
	if (configuredId !== accessKeyId || configuredSecret !== secretAccessKey) {
		await setConfig(`${configPrefix}.accessKeyId`, accessKeyId);
		await setConfig(`${configPrefix}.secretAccessKey`, secretAccessKey);
		changes.push(`${configPrefix}.* written to ConfigValue`);
	}

	const permissions = key.data.buckets.find(
		(b) => b.id === bucketId,
	)?.permissions;
	if (!permissions?.read || !permissions?.write) {
		await api("POST", "AllowBucketKey", {
			bucketId,
			accessKeyId,
			permissions: { read: true, write: true },
		});
		changes.push(`${keyName} granted read/write on ${bucket}`);
	}
}

await sql.close();
console.log(
	changes.length > 0
		? `storage-init: ${changes.join("; ")}`
		: "storage-init: no changes",
);
