# GMD-043 — Layer inspector, rendering and detection

- [x] Restore the earlier slate/amber palette, contrast, typography and workspace dimensions; retain Files-first navigation and concise disclosure.
- [x] Add an accessible right-side layer inspector with source/output metadata, bounds, raster bands or vector attributes, downloads and zoom.
- [x] Read processed GeoTIFF pixels in a disposable GIS worker. Show sampled histograms and apply per-channel limits, gamma and band selection to both maps without altering stored data.
- [x] Run the existing ONNX detector on a bounded, source-resolution Web Mercator raster of the uploaded layer. Capture render/model settings, support cancellation, show/export geographic detections and make resolution/limits explicit.
- [x] Verify pixel math, geographic output, ownership/cancellation, real GIS browser workflows and regression checks. Record limitations and stage the changes.

The inspector owns at most one raster worker. Raster analysis uses the processed
TIFF, not Esri imagery or a screenshot. Histogram statistics use a bounded sample;
detection does not silently downsample beyond the stated source-resolution warp.
Vector detection is unavailable because the detector takes raster imagery.

Verified with 385 JavaScript checks, 25 Python checks, eight real S3 API checks,
and 36 focused map/persistence/layer regressions. Native Chrome checks cover
RGB and 16-bit/nodata rasters, actual pixel changes, band switching, vector
attributes/style, model preparation cancellation, repeated inspector ownership,
mobile width, GeoJSON results, storage reload and fresh-profile SeaweedFS access.
Actual published model execution passes on WebGPU and forced WASM; the synthetic
image produces zero real-model objects. Fixed-output tests separately establish
box projection and map display. Startup remains seven scripts and the 24-case
workspace layout suite passes, including dark/reduced motion.

[Recorded evidence](layer-inspector-measurements.json) includes model/source
fingerprints and practical limits. Preview screenshots are in ignored
`outputs/layer-details/`. Owned native storage daemons were stopped; retained data
and credentials stay in ignored runtime locations. The implementation is staged;
commit/push and Pages publication remain the user's next action.
