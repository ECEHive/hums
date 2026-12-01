# File Storage

Uploaded files (currently inventory item images) are stored in [Garage](https://garagehq.deuxfleurs.fr), a self-hosted S3-compatible object store that runs next to the other containers. Postgres holds a `File` row per object; the object key is the row's id.

| What | Where |
|---|---|
| Full images (native resolution up to 8192px, WebP q85; ~2–3 MB for a 12 MP photo) | Garage bucket `inventory-images` |
| Thumbnails (≤128px WebP), one per image | Garage bucket `inventory-images` |
| S3 access keys | Configuration > File Storage (stored in `ConfigValue`) |
| Garage RPC secret | `garage.toml`, mounted into the Garage container only |

Every upload is re-encoded server-side (HEIC via `heif-dec`, everything else via `sharp`), so only pixels are stored: no EXIF, no GPS, no embedded scripts. Files are served by the HUMS server at `/api/files/:id` with `nosniff` and a sandboxing CSP; Garage is never exposed.

## Production setup (once, by hand)

1. Copy `garage.sample.toml` to `garage.toml` next to your compose file, fill in `rpc_secret` (`openssl rand -hex 32`), and `chmod 600` it. Keep it out of `.env`: the server container loads all of `.env`. The sample binds RPC to localhost and has no admin API, so only the S3 port is reachable from other containers.
2. Add the `garage` service and the `garage_meta` / `garage_data` volumes from `docker-compose.sample.yml`. Don't publish its ports.
3. Start it and provision it. `<garage>` is the container name (`hums-garage` in the sample):

   ```sh
   docker exec <garage> /garage node id -q                  # <node-id>@addr; use the part before @
   docker exec <garage> /garage layout assign -z dc1 -c 100G <node-id>
   docker exec <garage> /garage layout apply --version 1
   docker exec <garage> /garage bucket create inventory-images
   docker exec <garage> /garage key create hums-inventory   # prints Key ID (GK…) and Secret key
   docker exec <garage> /garage bucket allow --read --write inventory-images --key hums-inventory
   ```

4. In HUMS, open Configuration > File Storage and paste the key ID and secret. The defaults for endpoint (`http://garage:3900`) and region (`garage`) match the sample; change them only if you renamed the service or `s3_region`.

Until step 4 is done, uploads fail with "File storage is not configured" (HTTP 412).

## Rotating a key

1. `garage key create hums-inventory-2`, then `garage bucket allow --read --write inventory-images --key hums-inventory-2`.
2. Paste the new key into Configuration > File Storage. It applies to the next request; no restart.
3. `garage key delete --yes hums-inventory`.

A deleted key ID can never be reused.

## Operations

- **Backups:** there are none built in. Garage has no versioning, so a deleted object is gone. Back up through the S3 API (`rclone sync`, restic) plus `garage meta snapshot`, and back up Postgres in the same run so rows and objects match. Don't copy Garage's data directory while it runs.
- **Orphans:** uploads write the object before the database row. An hourly worker deletes objects without a row, and `File` rows without an owner, once they are over an hour old.
- **Caching:** file URLs are immutable, so browsers keep public files for a year. A deleted image stays visible in browsers that already loaded it.
- **Load:** one image is decoded at a time and 10 more may wait; beyond that uploads get HTTP 429 and the zip import offers a retry. HEIC files with several images (bursts) and damaged HEICs are rejected.
- **Single node:** the sample runs Garage with `replication_factor = 1`; a lost disk loses every image. That's the backup argument again.
- **Upgrades:** stay on v2.x. v3 needs `garage node convert-db` first.

## Development

The devcontainer runs Garage too. After running the Prisma migrations, `bun run storage:init` provisions the node, bucket and key and writes the key into `ConfigValue`; it is idempotent and safe to rerun. It writes to the database directly, so a running server picks the key up within 60 seconds (config cache). HEIC decoding needs `heif-dec`, which the devcontainer image installs (`libheif-examples`).
