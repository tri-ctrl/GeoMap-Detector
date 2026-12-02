# GMD-044 — Live devices and drone visualization

Status: proposed architecture, 2026-12-03. This document records analysis and an
implementation plan. Device integration and public hosting are still to be built.
Hardware choice and first-release camera requirements remain open.

## Recommended outcome

Add a **Live** workspace beside the existing Files and GIS tools. A connected
device appears as a moving map marker or 3D aircraft, with heading, trail,
connection age and optional battery/altitude/speed. Selecting it opens the existing
style of right-side details panel. A camera-equipped device can expose a live
video tile, follow view and camera footprint as its data capabilities allow.

There are four capabilities with different inputs and acceptance criteria:

| Capability | Required information | Proposed delivery |
| --- | --- | --- |
| Live GPS track | Position, time, device identity; altitude with a declared reference when available | First milestone |
| 3D aircraft and camera footprint | Position, aircraft attitude, camera/gimbal orientation, lens calibration and terrain | After telemetry qualification |
| Live camera window | An accessible encoded video feed and browser-compatible media transport | First camera milestone |
| Video projected onto terrain | Frame-aligned pose, calibrated camera, terrain and a projective renderer | Separate advanced milestone |

GPS-only devices will display their available position and accuracy. Course over
ground can supply a labelled movement direction; aircraft pitch/roll and camera
direction require actual sensor data. A synthetic first-person view of the globe
is labelled separately from the real camera feed. Creating an orthomosaic or
new 3D terrain from photographs is a subsequent reconstruction workflow.

## Existing repository fit

The following are observations from local source, not assumptions about an
external service:

- `frontend/map-view.js` already owns Cesium, Esri display basemaps, terrain,
  file data sources, picking, camera state and resource cleanup.
- Its viewer starts with `shouldAnimate: false`,
  `requestRenderMode: true` and `maximumRenderTimeChange: Infinity`. Live motion
  needs an owned clock and render scheduler, with idle settings restored on stop.
- `createScene.sync()` rebuilds the root AOI/detection entity collection. Live
  devices need a separate `CustomDataSource` with stable entity identities, so
  telemetry updates do not rebuild AOIs, annotations or uploaded layers.
- Picking currently expects `kind/index/layerId`. Device picking needs an
  explicit `deviceId` branch and a compatible callback.
- `frontend/app.js` owns the map, camera synchronization, lifecycle and lazy
  panels. A live controller should integrate there through a small interface.
- Native FastAPI services, Pages deployment and SeaweedFS integration already
  have examples in the repository. The inspected application has no live-device
  transport or media service yet.

Cesium provides sampled positions for time-based movement and a configurable
simulation clock. Reuse the installed version first, checking APIs against that
version during implementation. [Sampled positions](https://cesium.com/learn/cesiumjs/ref-doc/SampledPositionProperty.html),
[clock](https://cesium.com/learn/cesiumjs/ref-doc/Clock.html).

## Technology choices

| Area | Preferred choice | Fit and alternatives |
| --- | --- | --- |
| Globe and aircraft | Existing CesiumJS + glTF/GLB models; existing Leaflet for 2D | Reuses current maps, terrain and interactions. Use sampled positions and quaternion interpolation. |
| PX4 telemetry | MAVLink adapter using MAVSDK-Python | Typed telemetry subscriptions; qualify required messages and timestamp availability on the actual firmware. |
| ArduPilot telemetry | MAVLink adapter using pymavlink, or qualified MAVSDK support | pymavlink exposes raw dialect messages when a typed SDK lacks the required data. |
| Supported DJI enterprise devices | DJI Cloud API through Pilot 2 or Dock | Requires exact aircraft/controller/payload/firmware support. Other DJI devices need a separately qualified supported SDK/bridge. |
| Generic GPS | HTTPS/MQTT adapter; NMEA parsing at an edge bridge when necessary | A device capability contract lets trackers use the same map without camera fields. |
| Browser telemetry | FastAPI + authenticated WSS | Snapshot on connect, bounded incremental updates and reconnect/resume. |
| Device broker | Mosquitto when MQTT is required | Useful for DJI and multiple edge producers. A direct edge-to-gateway HTTPS/WSS path can serve the first compatible device. |
| Browser video | MediaMTX + WebRTC/WHEP | Ingest supported RTSP/RTMP/SRT feeds; use FFmpeg/GStreamer only when bridging or transcoding is necessary. |
| History | SQLite for a single-host pilot; PostgreSQL/PostGIS for shared/spatial history; SeaweedFS S3 for large artifacts | Store session/device indexes in the database, and compressed telemetry segments, recordings and snapshots as objects. |
| Simulation | Deterministic route replay, then PX4 SITL + Gazebo | First validate UI, then an actual autopilot protocol and camera-capable simulator configuration. |

MAVSDK exposes position, attitude, GPS and battery telemetry. ArduPilot documents
MAVLink integration and both SDK options. [MAVSDK telemetry](https://mavsdk.mavlink.io/main/en/cpp/guide/telemetry.html),
[ArduPilot interface](https://docs.ardupilot.org/dev/docs/mavlink-commands.html).

DJI documents third-party cloud access through supported Pilot 2/Dock products
and MQTT-based integration. Check the support matrix before choosing the adapter.
[DJI Cloud API](https://developer.dji.com/cloud-api/),
[official live-stream flow](https://github.com/dji-sdk/Cloud-API-Doc/blob/master/docs/en/30.feature-set/10.pilot-feature-set/30.pilot-livestream.md).

MediaMTX has native installation options and browser WebRTC/WHEP delivery. Media
connectivity requires reachable ICE candidates and may need TURN through
restrictive networks; HTTPS signaling alone does not establish the media path.
Qualify H.264 profile/B-frame behavior and browser decode support early.
[Native installation](https://mediamtx.org/docs/kickoff/install),
[WebRTC delivery](https://mediamtx.org/docs/read/webrtc),
[codec/connectivity details](https://mediamtx.org/docs/features/webrtc-specific-features).

Mosquitto is a lightweight MQTT broker. PX4 supports Gazebo simulation; pin a
compatible PX4/Gazebo pair and qualify a camera model separately.
[Mosquitto](https://mosquitto.org/),
[PX4 Gazebo](https://docs.px4.io/v1.18/en/sim_gazebo_gz/).

## Deployment and data flow

```mermaid
flowchart LR
  D[Drone or GPS tracker] --> E[Controller, dock or edge bridge]
  E -->|Telemetry over authenticated TLS| T[Live gateway and device adapters]
  T -->|WSS: snapshot and updates| W[GitHub Pages app: Cesium and Leaflet]
  E -->|Supported camera transport| M[MediaMTX]
  M -->|WebRTC / WHEP| W
  T --> P[Flight/session database]
  T --> S[SeaweedFS telemetry segments]
  M --> R[Recording spool and archive worker]
  R --> S
```

Keep the frontend at `https://tri-ctrl.github.io/GeoMap-Detector/`. Deploy the live
gateway and media runtime on an always-on host with public TLS endpoints, for
example a separately provisioned `live.<your-domain>` and `video.<your-domain>`.
These are proposed names, not existing deployments. GitHub Actions can test and
deploy those services; GitHub Pages supplies static hosting.
[GitHub Pages hosting model](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages).

For the first deployment, use native Python, MediaMTX, optional Mosquitto and
systemd/Caddy on a Linux host. Make ports configurable and preflight conflicts,
following the existing native SeaweedFS launcher. A ground-station/companion
bridge should establish outbound authenticated connections across the internet.
Use source-supported camera publishing or an edge bridge for feeds on a private
network. A browser cannot consume a raw MAVLink UDP stream or an ordinary RTSP
camera URL as its normal web transport.

Publish a separate `live-config.json` with public API/media locations and feature
availability. Device enrollment stores source credentials on the backend/edge;
the operator selects registered devices in the application. Authenticate device
publishers and viewer subscriptions separately, authorize each device, validate
WebSocket origins, and issue short-lived browser/media credentials. Broker and
device secrets stay off the static site.

Keep live delivery on WSS and WebRTC. Existing Airflow/ingestion jobs remain
appropriate for completed recordings, imagery conversion and later reconstruction.
Add Redis or a broker-backed fan-out layer when multiple gateway processes need
to share current state. Qualify a media SFU/CDN if measured viewer fan-out warrants
it; a simple first deployment can use MediaMTX.

Give flight recording a dedicated archive API, object prefix and session manifest.
Roll video/telemetry into bounded segments, define retention and publish finalized
segments through a recoverable spool. Recording admission limits are independent
of the current 128 MiB Directory Files upload limit. Files can expose a flight's
exports and manifest without turning every media segment into an uploaded layer.

## Telemetry and timing contract

Define a versioned message schema before writing a hardware adapter:

| Field group | Contract |
| --- | --- |
| Identity | Device ID, connection/session ID, sequence and schema version; retain source system/component IDs |
| Time | Source event time, server receive time, timestamp origin/clock and uncertainty; retain boot time when provided |
| Position | WGS84 longitude/latitude, validity and horizontal/vertical accuracy |
| Height | Value and explicit reference: ellipsoid, AMSL, AGL or takeoff-relative; retain raw values and conversion provenance |
| Motion | Velocity with declared axes/units, heading or course with provenance |
| Attitude | Quaternion with explicit component order, direction, parent frame and body axes |
| Camera | Camera ID, gimbal pose/frame, camera-to-body extrinsics, active lens/zoom and calibration ID |
| Health | GPS fix, battery when available, independent telemetry/video connection state and age |
| Media | Stream ID, codec/capabilities, frame/PTS-to-UTC mapping and synchronization quality when available |
| Capabilities | Position, altitude, attitude, gimbal, video and calibration availability; unknown values stay unknown |

Convert each source's body/navigation frames to a tested ECEF/model convention
before using orientation in the globe. Convert altitude to ellipsoid height for
Cesium using a declared geoid/terrain/home reference as needed. An unknown height
reference supports a labelled 2D position until a valid 3D conversion is available.
Cesium's coordinate API defines its height relative to the ellipsoid.
[Coordinate contract](https://cesium.com/learn/cesiumjs/ref-doc/Cartesian3.html).

Maintain clock-offset estimates and timestamp provenance. Some MAVSDK telemetry
types expose source timestamps while others require reception-time estimates;
the adapter must preserve that distinction. Derive aircraft pose for each video
frame's capture time, accounting for transport and decode delay. Show alignment
quality when the source cannot supply a reliable mapping.
[MAVSDK time synchronization](https://mavsdk.mavlink.io/main/en/cpp/guide/time_sync.html).

Measure latency across the camera encoder, upstream transport, media gateway and
browser. WebRTC delivery cannot remove buffering already introduced by the camera
or a vendor's RTMP pipeline.

## Rendering and failure behavior

- Maintain stable per-device entities in an independent data source; update
  position/orientation samples in place and batch UI changes.
- Start with 5–10 Hz telemetry where the source permits it. Use a small tunable
  interpolation buffer and a render scheduler targeting 30 fps on a declared test
  device. Measure the added display delay; smoother animation is not fresher data.
- Bound sample buffers, trail length, viewer queues and history fetches. Keep the
  selected device's video active by default. Decimate old trail points separately
  from stored telemetry.
- Treat duplicates, reordering, reconnects and device reboot as explicit cases.
  Sequence numbers restart within a new connection/session, and gaps break trails.
  Take a fresh snapshot after reconnect and backfill history independently.
- Use source-aware stale timers and monotonic reception timers. A 10 Hz test feed
  can start with 2 s stale / 10 s offline thresholds; slower trackers need their
  own policy. Freeze or hide stale poses and stop prediction after a short bound.
- Follow mode releases camera ownership on manual pan, unless explicitly locked.
  Test the Leaflet/Cesium camera feedback path. Give live/replay clock ownership
  explicit lifecycle and restore idle rendering when the live view is inactive.
- Use latest available display imagery by default for Live. Label current devices
  when shown over historical Wayback imagery, keeping capture/imagery times clear.
- Close sockets, peer connections, timers, tracks, data sources and GPU resources
  on disable, page suspension or selection replacement.

For a camera footprint, transform calibrated camera rays through camera, gimbal,
body and Earth frames and intersect them with a declared terrain model. Start with
an explicitly approximate ellipsoid/plane footprint where necessary. Handle rays
above the horizon and unavailable terrain. Cache and throttle terrain queries.

Terrain-projected video requires its own prototype: dynamic texture upload,
projective texture coordinates, depth/occlusion handling, terrain resolution,
zoom/distortion correction and measured alignment error. A textured rectangle is
only an approximation. A clock/video synchronizer alone does not implement camera
georegistration or terrain projection.

## User interface

Keep Files first and retain the user's slate/amber palette and dimensions.
Add a compact Live navigation item, device list and small status indicators.
Selecting a device opens details with live speed/height/battery/connection age,
Follow, trail toggle, camera toggle and Replay actions. Show simulation, stale
state, altitude reference and approximate footprint status when relevant. Put
camera calibration and protocol configuration in advanced/admin controls.

## Proposed module boundaries

```text
services/live-gateway/        FastAPI, authorization, device/session registry,
                             adapter interfaces, snapshot/WSS fan-out, recorder
services/device-bridge/       optional edge MAVLink/NMEA/vendor bridge
services/media/               MediaMTX, native service and archive configuration
services/live-simulator/      deterministic routes and simulator integration
frontend/live-devices.js      transport, bounded state and compact device UI
frontend/live-map.js          Cesium/Leaflet device rendering and camera ownership
frontend/live-video.js        WHEP player, media lifecycle and timing metadata
frontend/live-config.json     published public configuration; no credentials
```

Keep adapter data conversion, browser state, map rendering and media playback
separable. Reuse the existing backend/storage helpers through narrow interfaces;
avoid turning `app.js` into the protocol parser or a per-frame processing loop.

Implementation milestones and verification gates are in
[live-device-tasks.md](live-device-tasks.md).
