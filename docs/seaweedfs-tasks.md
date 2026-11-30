# GMD-041 — Shared file storage with SeaweedFS

The current Pages application saves originals and generated artifacts as binary
Blobs in IndexedDB. Shared storage requires a server that signs S3 requests and
keeps a durable directory/catalog; SeaweedFS supplies the object-storage layer.
Storage credentials must stay on that server.

## Tasks

- [x] Inspect existing S3 upload/catalog code and current SeaweedFS documentation.
- [x] Provide a pinned native SeaweedFS setup with persistent data and credentials.
- [x] Integrate remote storage for original files and processed artifacts.
- [x] Provide deployment configuration and instructions for a persistent HTTPS host.
- [x] Verify actual presigned uploads/downloads, processing, reload and persistence.
- [x] Record limits/publication status and stage the implementation.

Keep the working browser-only mode available. Existing browser-local files remain
local until explicitly uploaded to remote storage. Public deployment needs a
server/domain; do not invent a deployed endpoint or put credentials in Pages.

Implemented browser-processing/shared-storage mode using a small authenticated
S3 catalog API; the existing full server-ingestion mode remains available.
SeaweedFS 4.55's official native binary was SHA-256 verified. Actual signed
uploads, source preservation, JPEG/GCP and RGB/affine TIFFs, globe textures,
output-upload failure/retry, catalog reload/deletion and fresh-profile reads pass.
Originals and processed artifacts remain readable after a full native daemon
restart. Explicit port conflicts leave the existing services intact; graceful
supervisor shutdown releases its daemons and ports. Test services were stopped,
and their generated credentials/data remain in ignored local paths.

377 JavaScript tests, 25 existing Python tests and 8 real-SeaweedFS API tests pass.
The Linux workflow/unit/Caddy files are prepared; actual GitHub CI execution,
Linux public-host deployment and Pages publication have not been performed.
[Verification record](gmd-041-verification.json) · [Deployment guide](seaweedfs-storage.md).
