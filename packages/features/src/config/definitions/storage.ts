import { defineConfig, type ExtractConfigType } from "../types";

export const storageConfig = defineConfig({
	groups: [
		{
			id: "storage-connection",
			label: "File Storage",
			description:
				"Connection to the S3-compatible object store (Garage) that holds uploaded files",
			icon: "HardDrive",
			fields: [
				{
					key: "storage.endpoint",
					label: "Endpoint",
					description: "S3 API URL as seen from the HUMS server",
					type: "text",
					defaultValue: "http://garage:3900",
				},
				{
					key: "storage.region",
					label: "Region",
					description: "Must match s3_region in garage.toml",
					type: "text",
					defaultValue: "garage",
				},
			],
		},
		{
			id: "storage-inventory",
			label: "Inventory Images Bucket",
			description:
				'Access key for the "inventory-images" bucket. Create it with "garage key create" and grant it read/write on that bucket only.',
			icon: "Image",
			fields: [
				{
					key: "storage.inventory.accessKeyId",
					label: "Access Key ID",
					description: "Starts with GK",
					type: "text",
					defaultValue: "",
				},
				{
					key: "storage.inventory.secretAccessKey",
					label: "Secret Access Key",
					type: "secret",
					defaultValue: "",
				},
			],
		},
	],
} as const);

export type StorageConfigType = ExtractConfigType<typeof storageConfig>;
