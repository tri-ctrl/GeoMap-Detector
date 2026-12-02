# GMD-044 — Live device implementation plan

Status: planned, 2026-12-03. Research/design is complete; implementation has not
started. First-device details and desired camera capability are requested.
Architecture: [live-device-design.md](live-device-design.md).

## Milestones

| Milestone | Work and deliverable | Acceptance gate |
| --- | --- | --- |
| P0 — Hardware and contract | Identify the aircraft/GPS model, controller/dock/companion, firmware, protocols, network path, video codec, altitude reference and timestamp/calibration availability. Define schema and capability matrix. | Capture an authorized real sample and identify the supported SDK path. Document missing capabilities. |
| P1 — Simulation and map | Deterministic simulated route with the real schema; lazy Live panel, 2D/3D position, stable model entities, trail, follow, stale state, right-side details and owned clock/scheduler. | Run from the Pages frontend without hardware; all simulated feeds are labelled. Existing Files/AOI/annotation/timeline workflows remain functional. |
| P2 — Real telemetry | Native live gateway and first selected hardware adapter; authenticated publisher/viewer, snapshot and WSS updates, reconnect, sequence/session handling and altitude/frame conversion. | A physical device updates the public Pages app through the deployed host. Measured positions, orientation and altitude match reference observations and declared datums. |
| P3 — Camera video | MediaMTX ingestion, selected-camera WHEP player, codec qualification, optional transcode, public ICE/TURN connectivity and independent video status. | Play a real feed across two networks; measure capture-to-display latency and recover from stream/network restart without leaked peers. |
| P4 — Camera geometry | Calibrated gimbal/body/camera transforms, frustum, approximate and terrain-derived footprints; pose/video timestamp alignment. | Synthetic known-camera geometry tests pass; compare real surveyed/reference points and report measured errors and alignment quality. |
| P5 — History and replay | Flight/session index, compressed telemetry objects, recording spool/archive to SeaweedFS, bounded replay and export tracks into Files. | Replay reconstructs ordered motion at the correct times, supports seek/speed and survives service/browser restart. Stored records retain raw timing/datums. |
| P6 — Deployment and performance | Native launchers/systemd, TLS/public configuration, configurable ports, CI with real browser/media fixtures, load/lifecycle checks and public smoke tests. | Final-source deployment parity, authenticated external connectivity, bounded buffers and repeated start/stop/reconnect tests pass on declared hardware. |
| P7 — Advanced optional work | Terrain-projected live video, larger fleets/viewer fan-out, and live inference or later photogrammetry as separately scoped additions. | Separate accuracy, media synchronization, GPU performance and storage budgets pass before enabling each feature. |

P0 and P1 can progress together. Real telemetry requires P0 qualification.
Camera video depends on a supported feed; footprint fidelity depends on valid
pose, calibration and terrain. P5 can follow the telemetry milestone without
waiting for advanced video projection. Integrate deployment/CI work throughout;
P6 is the final production acceptance gate.

## Work checklist

- [x] Inspect current map, picking, render loop, service and hosting architecture.
- [x] Research primary documentation and record the recommended stack/tradeoffs.
- [x] Define phased scope, module boundaries, failure behavior and validation gates.
- [ ] Confirm the first device and whether the MVP needs position, video or terrain projection.
- [ ] Capture/qualify telemetry and camera capabilities; finalize versioned schema.
- [ ] Implement deterministic simulation and independent live-map ownership.
- [ ] Implement gateway/adapter interfaces, first real adapter and public WSS.
- [ ] Implement MediaMTX/WHEP playback and measure real cross-network latency.
- [ ] Implement calibrated footprint and timestamp/altitude/frame tests.
- [ ] Implement recording, retention, replay and export through existing storage.
- [ ] Implement native deployment, targeted CI and public smoke tests.
- [ ] Produce measured acceptance evidence before marking the feature delivered.

## Initial engineering targets

These are proposed acceptance targets, not measured platform performance:

- Ten devices at 10 telemetry updates/s, with one selected 720p video stream where
  the source supports it; declare browser/hardware and actual encoding settings.
- Smooth 30 fps visualization on the chosen reference desktop, with a lower-cost
  marker view for limited devices.
- Controlled-test telemetry display age p95 at or below 1 s. Report event-time and
  receive-time measurements separately and include interpolation delay.
- Aim for video capture-to-display latency below 1 s on the qualified test path;
  treat actual radio/network/codec latency as a measured dependency.
- Start with a 60 s pose buffer and bounded/decimated visible trails; tune capacity
  from soak results. All queues have explicit limits and overflow behavior.
- A 30-minute soak and repeated connect/disconnect/selection/replay cycles leave
  no growing socket, peer, timer, entity or retained-media counts. Record browser
  memory observations rather than treating estimates as measured heap bounds.

## Test matrix

1. Schema validation, invalid coordinates, missing data, quaternion conventions,
   units, geoid/home/terrain conversions and device reboots.
2. Interpolation and time alignment with irregular rates, jitter, duplicates,
   clock offsets, UTC jumps, late packets and reconnect snapshots.
3. Simulation and real-adapter tests through the same message contract; retain
   provenance so a simulated run cannot be confused with a physical device.
4. Native browser map/picking/follow, Files/AOI editing, historical imagery labels,
   2D/3D switches, background tabs, page restore, mobile and reduced motion.
5. Media codec failures, absent streams, video/telemetry arriving independently,
   NAT/TURN paths, interrupted links, reconnect and selected-camera cleanup.
6. Known camera/terrain geometry, missing calibration, upward rays, terrain gaps,
   frame capture-time matching and error measured against reference locations.
7. Per-device authorization, viewer/device identity separation, malformed payloads,
   bounded fan-out, history retention and service restart/replay correctness.

## Inputs that determine effort

The first implementation estimate should follow P0: vendor support/access,
availability of a telemetry sample and video endpoint, host/domain/network access,
number of devices/viewers, required retention, acceptable latency and footprint
accuracy. Calibrated terrain video projection and live reconstruction should have
their own estimates. The recommended first delivery is simulated/real device
tracking, then a live camera tile and qualified footprint.
