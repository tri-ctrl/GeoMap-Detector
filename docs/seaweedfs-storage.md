# Shared storage with SeaweedFS

SeaweedFS mode stores original files and generated artifacts on a persistent
server. The existing GIS worker still processes them in the browser, including
JPEG TIFF decoding and GCP georeferencing. A small FastAPI service signs S3
requests and keeps a SQLite directory/catalog. It needs no Docker, Airflow,
Kafka, PostgreSQL or native GDAL installation.

```
GitHub Pages → authenticated catalog API → SQLite metadata
           ↘ signed PUT/GET → SeaweedFS S3 → persistent server disk
Browser GIS worker → processed TIFF / GeoJSON / PNG → signed PUT → SeaweedFS
```

## Where files live

The S3 bucket is `geomap-files` by default:

- `uploads/{id}/source`: the unchanged original file bytes.
- `processed/{id}/{attempt}/{layer}/{artifact}`: generated artifacts.
- `staging/{id}/...`: temporary uploads; a one-day expiration policy is installed.

SeaweedFS stores the objects as managed volume/chunk files and filer metadata
under `SEAWEED_DATA`. On the example Linux host that is `/srv/geomap/storage`.
The catalog is `/srv/geomap/catalog/catalog.sqlite3`. Preserve both directories
and the stable credentials. These are separate from the browser's IndexedDB.
Existing local files are not automatically migrated: download their originals
and upload them again after selecting shared storage mode.

## Native local verification

Use Python 3.12. The existing services virtual environment can be reused; a new
installation only needs the storage API dependencies:

```sh
python3 -m venv .runtime/venvs/storage
.runtime/venvs/storage/bin/pip install -r services/file-storage/requirements.txt
.runtime/venvs/storage/bin/python scripts/seaweed_storage.py install
.runtime/venvs/storage/bin/python scripts/seaweed_storage.py init
.runtime/venvs/storage/bin/python scripts/seaweed_storage.py start
```

`install` downloads the official SeaweedFS 4.55 binary and checks its pinned
SHA-256. Linux amd64/arm64 and macOS arm64 are supported. `init` generates unique
keys/token in ignored `.env.seaweedfs` with owner-only permissions and never
overwrites an existing configuration. `start` runs only its own two children;
Ctrl+C stops them. Data is retained under ignored `.runtime/`.

Default loopback ports are S3 **18333**, catalog API **8128**, master **19333**,
volume **19340**, filer **18888** plus derived internal gRPC listeners. A port
conflict is reported before startup. Do not expose the internal listeners.
Change `FILES_API_PORT`, `SEAWEED_MASTER_PORT`, `SEAWEED_VOLUME_PORT`,
`SEAWEED_FILER_PORT` or the port in `S3_ENDPOINT` when needed. Update the Caddy
upstreams and public endpoint accordingly.
The generated configuration permits the public portal origin and the local
browser-test origin `http://127.0.0.1:8127`.

To test the frontend locally, temporarily serve an `ingestion-config.json` with
`{"mode":"seaweedfs","api_url":"http://127.0.0.1:8128"}`. Keep this local setting
out of a Pages deployment. Files asks for the **storage API token**, remembered
in sessionStorage for that tab; it never receives the S3 access or secret key.
The token is `FILES_API_TOKEN` in the private environment file.

## Recommended first deployment

Use one persistent Linux VPS/VM with a mounted SSD/block volume and two HTTPS
DNS names, for example `files.example.com` and `objects.example.com`. A starting
estimate for a small workspace is 2 vCPU / 4 GiB RAM, with disk sized for your
originals, outputs, temporary uploads and backups. Processing remains on users'
devices. This is a capacity estimate, not a measured production sizing claim.

The application can remain on GitHub Pages. Pages is static hosting and cannot
run the storage daemon or catalog API. GitHub Actions can test/deploy source,
but hosted runners are not the persistent storage host.

1. Install Python 3.12+, Caddy and Git on the Linux host. Create a `geomap` service
   account. Clone this repository into `/srv/geomap/app`; create
   `/srv/geomap/storage`, `/srv/geomap/catalog` and `/etc/geomap` owned by that account.
2. Create `/srv/geomap/venv`, install
   `services/file-storage/requirements.txt`, then run the verified binary installer
   as `geomap`.
3. Generate `/etc/geomap/files.env` using `seaweed_storage.py --env-file
   /etc/geomap/files.env init`, then edit it to match
   [.env.seaweedfs.example](../.env.seaweedfs.example). Keep the generated secrets.
   Set `SEAWEED_DATA`, `FILES_DATABASE`, and the public S3 URL to the real paths/domain.
4. Install the two units from `services/seaweedfs/` into `/etc/systemd/system/`.
   Enable them with `systemctl enable --now geomap-seaweedfs geomap-file-storage`.
   The API waits for S3 readiness and installs the bucket's CORS/expiration settings.
5. Point both DNS records at the server, replace the domains in
   `services/seaweedfs/Caddyfile.example`, and load it in Caddy. Keep S3 signed paths,
   queries and Host unchanged. Expose only HTTPS (and HTTP for certificate issuance),
   plus your administrative SSH access.
6. Set these **GitHub repository Actions variables** and publish Pages:

   ```text
   FILES_STORAGE_MODE=seaweedfs
   INGESTION_API_URL=https://files.example.com
   ```

   These contain public configuration only. Do not put either storage credential
   or the access token in repository variables or generated frontend JSON.
7. Open Files, unlock using `FILES_API_TOKEN`, upload a file and choose **View on
   globe**. Open another device/tab, unlock and confirm the same shared directory.

Empty `INGESTION_API_URL` retains browser-only storage. A remote API URL without
`FILES_STORAGE_MODE=seaweedfs` retains the existing server-ingestion workflow.
If you already run that full stack, its existing `S3_ENDPOINT`,
`S3_PUBLIC_ENDPOINT`, access key/secret and bucket can also target SeaweedFS.

## Ownership, recovery and backup

This is a single shared workspace. Everyone with the API token can read, upload,
move and delete its files. It does not implement per-user accounts or tenants.
Original uploads and generated artifacts transfer directly through signed URLs
lasting five minutes. Before publication the API checks stored sizes/types and
copies objects to final keys; those final keys never have presigned write URLs.
Only a complete artifact set becomes visible. Stale attempts cannot publish over
a retry. Stopped processing retains the original; interrupted attempts become
retryable after a ten-minute lease expires. Original transfer can be reselected
and retried, but this storage mode restarts that PUT rather than uploading chunks.

Browser limits remain: 128 MiB per input, 256 MiB total generated artifacts,
20 processed layers and the existing decoded-pixel/geometry/worker limits. The
remote catalog is bounded to 1,000 files and 1,000 directories. Disk capacity
still needs operational monitoring; there is no per-user storage quota.

Back up the **entire** SeaweedFS data directory, the catalog (including SQLite
WAL state), and the environment file containing stable secrets. For a simple
consistent backup, stop both services first, copy these to another disk/host,
then restart. A single VM has no host-level failover; use SeaweedFS's documented
multi-master/replicated-volume deployment when that is required. Object deletion
can leave allocated volume space pending SeaweedFS compaction.

## Verification

```sh
# Install httpx only for the integration test client.
.runtime/venvs/storage/bin/pip install httpx==0.28.1
FILES_TEST_ENV=.env.seaweedfs .runtime/venvs/storage/bin/python -m unittest discover -s tests/file_storage -v
npm test
```

The native browser regression also accepts `GMD_FILES_STORAGE_API`,
`GMD_FILES_S3_ORIGIN` and `GMD_FILES_ACCESS_TOKEN` to exercise the actual shared
storage mode. Do not log the token. Public hosting/publication is a separate step;
local tests do not establish a live remote deployment.

With native services running, `python scripts/test_seaweed_browser.py` reads the
private configuration and runs the full shared-storage browser regression plus
a fresh-profile read. `--persistence-only` repeats the read after a service restart.
The dedicated `seaweed-storage.yml` GitHub Actions workflow runs these checks
against a real pinned native SeaweedFS process on Linux.

Sources: [SeaweedFS mini](https://github.com/seaweedfs/seaweedfs/wiki/Quick-Start-with-weed-mini),
[production deployment](https://github.com/seaweedfs/seaweedfs/wiki/Production-Setup),
[GitHub Pages hosting](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages),
[Caddy reverse proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy).
