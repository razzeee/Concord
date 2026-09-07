# Penpot provider

Read-only Penpot 2.17.2 JSON RPC adapter. `createPenpotProvider(baseUrl, token, fetchImplementation?)` returns the exported `PenpotProvider` interface:

- `testConnection(): Promise<{ id: string; name: string }>`
- `readFile(fileId: string): Promise<PenpotSnapshot>`
- `listSnapshots(fileId: string): Promise<{ id: string; label: string; revision: number }[]>`
- `readSnapshot(fileId: string, snapshotId: string): Promise<PenpotSnapshot>`

`PenpotError.code` is `penpot_credential_revoked`, `penpot_rate_limited`, `penpot_unavailable`, or `penpot_invalid_response`. Messages contain no upstream body, URL, token or exception cause. HTTP 401/403 mean invalid credentials or insufficient permission, not proof that the PAT was revoked. HTTP 404 is unavailable, since Penpot also uses it to hide inaccessible files.

Requests use `Authorization: Token <PAT>`, JSON POST bodies, `Accept: application/json`, and `X-Client: concord`. Base URL path prefixes are preserved. Credentials, query strings, fragments and non-HTTP protocols in base URLs are rejected. Redirects are not followed. Each request has a 15-second deadline covering headers and streamed body reads, with a 32 MiB decoded-body byte limit. Callers remain responsible for deployment-level outbound network restrictions on owner-supplied URLs.

## Snapshot semantics

`revision` is source `revn`. Current `version` is source `vern`, not the file-format `version`. Historical `version` is always zero because Penpot generates a random `vern` for every historical read.

`document` retains the complete JSON file response, including design data, permissions, source revision and generated historical `vern`. The SHA-256 checksum covers canonical JSON of `{ id, name, data, version }` for current files and `{ id, data, version }` for historical snapshots, where `version` is the source file-format version. Historical reads return the snapshot's stored file-format version, but the current file name; omitting that name prevents a current-file rename from changing retained historical checksums. Current-file renames still change current checksums. Object keys are sorted recursively; array order and all nested design properties are retained. Top-level revision counters, timestamps, permissions and storage metadata do not affect the content checksum. Consumers must track source revisions separately, even when checksums match.

Historical responses contain current file metadata with historical data, file-format `version`, features and `revn` overlaid. Consequently `name`, `sourceModifiedAt`, project information and source links describe the file metadata returned by Penpot, not a claimed historical edit timestamp or a version-specific browser link. The snapshot UUID passed to `readSnapshot` must be retained by the caller as provenance; the API response itself does not include it.

Snapshot lists exclude null labels in the upstream SQL query, including for system snapshots. System snapshot creation generates a `snapshot-<timestamp>` label when none is supplied. A null label in a list response is therefore rejected as malformed rather than replaced with an invented label.

The object index includes the file, non-root frames as boards, page flows and non-deleted local component definitions. Empty labels are valid. Deleted component data and all other shapes remain in `document`. Optional flows/components may be absent; required pages, page indexes and object maps must be resolved and well-formed. Feature negotiation is omitted so `get-file` resolves pointer/object maps server-side. Unresolved or malformed collections are rejected rather than imported as empty designs.

External library references remain intact in `document.data`. This adapter does not fetch library files, assert access to them, or present referenced components as imported definitions. Select and import an accessible library file separately if its definitions are required. This is JSON design-data import, not an archive or image export. Webhook secret-URL authentication, payload hashing, polling and persistence belong to the API/worker integration, not this provider. No webhook HMAC is implemented.

## Verification

Run `pnpm --filter @concord/penpot test`, `pnpm --filter @concord/penpot check`, and `pnpm --filter @concord/penpot build`.

The fixture tests use the injected fetch seam. Fixtures are reduced, source-derived JSON examples, not claimed live captures. For the read-only live test, prepare a disposable Penpot 2.17.2 deployment with a PAT and an accessible file containing at least one saved version. Set all three variables:

- `PENPOT_TEST_URL`: deployment base URL, including any path prefix.
- `PENPOT_TEST_TOKEN`: personal access token with access to the file.
- `PENPOT_TEST_FILE_ID`: UUID of that file.

Run `pnpm --filter @concord/penpot test:penpot`. Without all three variables the live test is skipped. The test reads the actual profile, current file, snapshot list and a historical snapshot twice; it does not provision or mutate the deployment.

## Primary sources

- [File RPCs and pointer realization](https://github.com/penpot/penpot/blob/2.17.2/backend/src/app/rpc/commands/files.clj)
- [Snapshot RPCs and generated historical vern](https://github.com/penpot/penpot/blob/2.17.2/backend/src/app/rpc/commands/files_snapshot.clj)
- [Snapshot list query and bare vector response](https://github.com/penpot/penpot/blob/2.17.2/backend/src/app/features/file_snapshots.clj)
- [File data schema](https://github.com/penpot/penpot/blob/2.17.2/common/src/app/common/types/file.cljc)
- [Page and flow schemas](https://github.com/penpot/penpot/blob/2.17.2/common/src/app/common/types/page.cljc)
