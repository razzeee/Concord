# 01: Upgrade `@earendil-works/pi-durable` to 1.8.0 and switch to `createNodePiImages`

**What to build:** Upgrade Concord's `@earendil-works/pi-durable` dependency and its synchronized `@earendil-works/*` peer packages from `1.6.1` to `1.8.0`, and replace main-thread Photon image processing with `createNodePiImages` so tool-result images and user image attachments in Workbench threads are decoded and resized in a worker thread with bounded memory and idle cleanup.

**Blocked by:** None (can start immediately)

**Status:** completed

- [x] `@earendil-works/pi-durable`, `@earendil-works/chord`, `@earendil-works/pi-ai`, `@earendil-works/pi-codemode`, and `@earendil-works/pi-schema` are upgraded to `1.8.0` and lockfile is updated cleanly.
- [x] Hardcoded `pi-durable` provenance adapter version strings and corresponding test assertions reflect `1.8.0`.
- [x] Interactive Workbench threads use `createNodePiImages` (worker-thread mode with idle instance drop) for tool-result image fitting (`createFitImagesExtension`), `read` image handling, and user image attachment fitting (`fitImage`).
- [x] Any unused direct `@silvia-odwyer/photon` dependency is removed if no longer referenced anywhere in the repository.
- [x] Existing image-fitting tests (tool results and user attachments) and full package build, typecheck, and unit tests pass on `1.8.0`.
