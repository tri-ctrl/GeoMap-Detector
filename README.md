# GeoVision Annotator

Web portal for detecting and annotating aircraft, ships and other objects on
**Esri World Imagery Wayback** across many AOIs (airports, ports, bases) and many
imagery dates, with export of GeoJSON and AOI-clipped images.

Known issues, the implementation plan, and verification status are maintained in
[the task tracker](docs/tasks.md), with findings in [the performance review](docs/performance-review.md).

Ingestion can run as native Python without Docker: [standalone file conversion
and native Airflow services](docs/native-ingestion.md).
The public Pages app also supports [browser-local Directory Files ingestion](docs/browser-ingestion.md)
when no remote API is configured.
For shared original/processed files with browser processing, use the
[SeaweedFS storage setup and Linux deployment guide](docs/seaweedfs-storage.md).

```
AOIs (GeoJSON/KML/SHP/CSV)  ─┐
Wayback releases (latest /   ├─► mosaic tiles ─► clip to AOI ─► YOLO-OBB detection ─► GeoJSON + GeoTIFF/PNG ─► zip
  every local change / pick) ┘                                       │
                                     review in portal (accept / reject / reclass / redraw) ─► training set ─► fine-tune
```

## Run it in the browser (GitHub Pages, nothing to install)

**https://tri-ctrl.github.io/GeoMap-Detector/**

Everything happens on the visitor's computer: Wayback tiles are fetched by the browser, clipped
to each AOI on a canvas, run through YOLO11-OBB with ONNX Runtime Web (WebGPU on Chrome/Edge,
WebAssembly elsewhere), and packed into the export zip (GeoTIFF + PNG/world file + GeoJSON + previews).

One-time setup: **Settings → Pages → Source: GitHub Actions**. Every push to `main` then runs
`.github/workflows/pages.yml`, which exports the ONNX models (`scripts/export_onnx.py`) and publishes `frontend/`.

Speed guide: WebGPU is roughly 0.2–0.5 s per 1024 px chip; WebAssembly about 3 s. An airport at z18 is 30–70 chips.
Results live in the tab's memory, so export the zip before closing it. Reviewed annotations stay in the browser.

Training without a server: **Train → Download training dataset** (YOLO-OBB chips, labels, `data.yaml`),
train on any PC, Colab or Kaggle with the commands in its `TRAIN.md`, then **Detect → Load ONNX model**.

Run the static portal locally: `python scripts/export_onnx.py && cd frontend && python -m http.server 8080`.

After publishing, `pages.yml` checks that the served HTML, JavaScript and sample AOIs
match the checked-out source, and that both generated model URLs are available.
The generated model manifest is checked separately from the source placeholder.
Run the same check locally with Node 24:

```bash
node scripts/check_deployment.cjs --url https://tri-ctrl.github.io/GeoMap-Detector/
```

The optional browser checks use isolated temporary Chrome profiles and preserve
your normal browser data:

```bash
node tests/browser/deployment.cjs                 # served source, AOIs, real nano/small inference on GPU/WASM
node tests/browser/map_interactions.cjs --deployed # served source, map/image toggles and editing
```

Set `GMD_BROWSER_BIN` if Chrome is installed in a different location. For networks
using system-managed certificates, use `node --use-system-ca` for the commands above.
The default map check without `--deployed` uses local JavaScript overrides for testing
unpublished changes; it does not establish deployment parity.

Map startup loads detection, drawing and export JavaScript only when needed. The
last valid Wayback release list is saved locally and shown while it refreshes;
**Refresh dates** retries a failed refresh without changing the viewed release.
Orange **Imagery update near …** labels identify the queried AOI's historical
updates. Several releases may qualify; the active row is the viewed date and
checkboxes choose processing dates. Changing the AOI clears obsolete lookup results.

AOIs keep managed IDs when renamed, and detection/review identities belong to
the captured run and clip. In **Annotate → Recover legacy reviews**, link a saved
review to a selected prediction only when its release, known provenance and
original shape match. **Export originals** preserves unresolved records. See the
[identity and compatibility contract](docs/identity.md) for migration, export and
optional-server behavior.

Run `node --use-system-ca tests/browser/startup.cjs` for five cold/warm comparisons
of committed versus working-tree sources and real-browser first-use checks. It
uses a temporary local server/profile, real CDN/imagery requests and controlled
failure fixtures after sampling. `GVEngine.diagnostics()` exposes startup marks,
dependency timings and metadata refresh state; it does not measure detection accuracy.

Run `node tests/browser/startup-offline.cjs` for the deterministic CI startup check.
It serves the current sources under `/GeoMap-Detector/` in isolated Chrome, using
local vendor and imagery fixtures. It checks five cold/warm pairs, cached dates
before refresh, refresh failure/retry, page restoration, live Esri map startup and
first-use drawing. `--output report.json` records source hashes and controlled
timings; synthetic tiles do not measure live imagery performance.

Historical releases may lack imagery at the selected processing zoom. Before a
browser clip allocates its raster, the portal checks tile coverage across that
footprint. Confirmed unavailable dates appear separately in Results; completed
clips remain available and later dates continue. Network, timeout and decode
failures remain separate from confirmed absence. Partly covered clips retain
transparent missing areas and show **Incomplete imagery**, with counts limited
to the available tiles. ZIP `summary.json` includes job status and per-date
outcomes; missing dates have no detection count. Training exports refuse missing
imagery rather than using those areas as negative examples.

For example, the repository DXB sample has no 2016-04-20 tiles at z18, although
the provider reports coverage at z17. Selecting a lower **Imagery zoom** is an
explicit choice that changes image detail and needs detection-quality validation;
the coverage check keeps your requested date and the zoom selected by the tile
limit. Choose an available date to retain the same processing resolution.
`node --use-system-ca tests/browser/imagery.cjs` checks live coverage, a small
real detection job, and native PNG/TIFF/world-file/ZIP outputs in isolated Chrome;
add `--wasm` to verify the WASM provider.

## Optional Python server (large jobs, GPU training)

For file uploads through **MinIO → Kafka → Airflow → Docker ingestion**, use
[Directory Files](docs/upload-ingestion.md). Processed raster/vector layers display
independently on the 3D globe, with folders, visibility and opacity controls.
Run `docker compose up -d --build` for local development. For the public Pages
frontend, use [remote HTTPS services and GitHub deployment configuration](docs/remote-ingestion.md).
[Implementation tasks](docs/directory-files-tasks.md).

```bash
./run.sh            # Linux / macOS   (Windows: run.bat)
# open http://localhost:8000, or connect the Pages portal to it in Export → Processing
```

Python 3.10+. The first detection run downloads the YOLO11 OBB weights automatically.

## Workflow in the portal

| Tab | What you do |
|---|---|
| **AOIs** | Drop GeoJSON, KML, zipped Shapefile or CSV (`name,lat,lon`). Points become square AOIs (buffer in km). Or draw. *Load UAE sample* adds DXB, SHJ, AUH, DWC, Jebel Ali Port, Port Rashid. |
| **Wayback** | Browse every release on the map. Choose what to process: **Latest**, **All changes** (per AOI, every release where the imagery actually changed — a time series), or **Selected** releases. *Changes at AOI* marks the dates that exist for the active AOI. |
| **Detect** | Choose AOIs to process, model, classes (aircraft, ship, helicopter, storage tank, vehicles, harbor, bridge…), confidence and zoom (z18 ≈ 0.54 m/px in the UAE). Runs checked AOIs × the releases selected by your Wayback settings. |
| **Results** | Per AOI and date: object counts, a bar chart of objects per imagery date, clipped image overlay with detections. |
| **Annotate** | Click objects: Accept `A`, Reject `R`, Next `N`, Edit shape `E`, change class, delete; draw missed objects (box/polygon); add your own classes. *Save to training set*. |
| **Train** | Downloads a YOLO-OBB dataset built from saved annotations (1024 px chips from the same Wayback release). With the server connected, fine-tunes directly. |
| **Export** | Job zip, reviewed detections GeoJSON, AOIs, CSV table. |

In **Detect**, click **AOIs** beside **Run on … AOIs** to open the selection child
panel in the same area as the Object detection controls. The map stays visible
and interactive, with no modal or backdrop.
Search by AOI name and use the checkboxes, **Select all** or **Clear all**; search
filters rows without changing selections. Each row's **Zoom** button shows that
AOI on the map and keeps the child panel, search and checked choices in place.
Use **Back to Detect**, the close button or Escape to return to the detection controls.
The Run button shows the checked count and stays disabled with no selection.
While a browser job runs, it becomes **Queue on … AOIs** so another job can wait.
All AOIs start checked when the page opens. Choices stay
with their AOIs during this tab's session, including renames and removal of other
AOIs; map selection controls the view independently. Imports join an all-AOI
selection, but stay unchecked when a subset is chosen. Each run uses a snapshot,
so changes while it runs apply to the next job. Both processing engines use the subset.

The **Browser job queue** runs one job at a time, in submission order, with up to
10 waiting jobs. Each submission captures its model, AOIs, Wayback dates, classes,
confidence, zoom, tile limit and TIFF option. Use **Progress**, **Results** and
**Cancel job / Cancel queued** on the individual job cards. Cancelling a running
job waits for its processing to stop before the next job starts; completed clips
remain exportable. Identical unfinished submissions are deduplicated. The queue
shows the last five completed/cancelled jobs; all jobs remain in the Results
selector for this tab. Jobs and outputs are kept in tab memory; closing or leaving
the page cancels unfinished browser work. IndexedDB persistence remains planned.
The optional Python server keeps its existing single-submission UI behavior;
server processing and the browser queue do not start alongside each other in this tab.

In **Results → Objects per imagery date**, hover a bar to see its AOI, date,
model, total and per-class counts. Click a bar to open that clip on the map and
highlight its row in **AOI × date clips**. Selecting a table row also highlights
its bar. Bars support Tab, Enter and Space, including clips with zero objects;
incomplete imagery is identified in the hover description.

Clicking a detection opens its details in **Annotate** and preserves map zoom.
Detection layers stay above AOI outlines after redraws. Older numeric-string or
missing confidence/centre metadata displays safely without changing saved records.

## Outputs

```
<job_id>/                        (browser zip; outputs/<job_id>/ on the server)
  all_detections.geojson         every object, every AOI, every date (EPSG:4326)
  summary.json                   counts per AOI × date
  aois.geojson
  <AOI>/<YYYY-MM-DD>/
    image.tif                    GeoTIFF EPSG:3857, RGB + alpha, clipped to the AOI polygon
    image.png  image.pgw  image.prj   same clip as PNG + world file (opens in QGIS/ArcGIS)
    detections.geojson           oriented boxes with class, confidence, length_m, width_m, heading_deg
    preview_detections.jpg       clip with boxes drawn
    aoi.geojson
outputs/<job_id>.zip
```

Feature properties: `aoi_id, aoi_name, release, imagery_date, zoom, gsd_m, class, confidence,
length_m, width_m, heading_deg, centroid, status` (`predicted | verified | corrected | manual | rejected`).

## Headless batch (no browser)

```bash
python backend/batch.py my_airports.geojson --mode local --classes aircraft ship helicopter --zoom 18
python backend/batch.py ports.kml.geojson --mode selected --releases 31144 23001
python backend/batch.py aois.geojson --no-detect          # imagery clips only
```

## Notes

- **Model**: default `yolo11s-obb.pt` (DOTA v1, aerial). Use `yolo11m/l-obb` for accuracy, or your fine-tuned model.
  DOTA labels are mapped to friendly names (`plane → aircraft`, `storage tank → storage_tank`, …).
- **Large AOIs**: zoom steps down automatically to stay under 3,000 tiles per clip (`MAX_TILES` in `backend/wayback.py`).
- **Tile cache**: `cache/tiles/<release>/<z>/<x>/<y>.jpg`, reused across jobs and training.
- **Licensing**: Wayback imagery is subject to Esri's terms of use. Check that your use (especially
  bulk download and model training) is covered by your Esri/ArcGIS licence, and keep the attribution
  *Esri, Maxar, Earthstar Geographics, and the GIS User Community* on derived products.
