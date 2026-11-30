# Layer details, rendering and detection

In **Files**, expand an uploaded file and click the **ⓘ** icon beside its spatial
output. The same icon is available in **Map layers**. A panel opens on the right;
the map stays interactive. Close it with **×** or Escape.

**Details** contains the original/upload information, output size and identifiers,
WGS84 extent, raster dimensions/CRS/bands/nodata/metadata, or vector geometry counts
and attribute fields. Attribute previews show the first 20 features; Download
provides the complete layer.

For rasters, **Render** provides grayscale/RGB band selection, 256-bin histograms,
per-channel minimum/maximum sliders and numeric limits, gamma, a 2–98% automatic
stretch and Reset. A debounced update changes real PNG pixels in both Leaflet and
Cesium. Histograms describe a sample bounded to 2048 pixels on the longest edge;
16-bit/floating-point data keeps its raw numeric range during analysis. GDAL's
destination alpha preserves nodata and valid zero-valued RGB channels. Vector
layers have a color control.

**Detection** selects an existing built-in or imported browser ONNX model and
confidence. It uses the processed TIFF, selected bands and render limits to build
a north-up EPSG:3857 raster at GDAL's suggested source resolution. This is a
reprojection, not the small display preview or Esri basemap. The panel reports the
actual grid dimensions. The existing sliding-window ONNX inference, decoding and
suppression are reused. Geographic detections become a separate map layer; the
GeoJSON includes source IDs, run time, model fingerprint/provider/input size,
confidence, bands, render settings and the analysis transform. Export remains
available if the map's aggregate display budget cannot accommodate a dense run.

Stop cancels preparation or inference; reopen details to continue. Closing,
removing the source layer or suspending the page also cancels owned work. One
inspector GIS worker is retained at a time and terminated on close. The GIS worker
is stopped before model loading; pixel buffers transfer to the existing
job-scoped detection worker, and the model lease is released after the run.
Detection shares admission with other browser jobs.

Analysis supports processed TIFFs up to 128 MiB, 32 bands and a 512 MiB
conservative decoded-data estimate. Detection is limited to 16,777,216 pixels and
16,384 pixels per side, subject to the browser working-memory limit and a bounded
candidate budget. Larger rasters fail explicitly; they are not silently reduced
to the preview. Map limits remain eight layers, 10,000 features, 200,000 vertices
and 64 MiB raster display pixels in total.

Render changes and detection overlays belong to the current map session. Stored
originals and processed artifacts stay unchanged, in IndexedDB or SeaweedFS
according to the existing storage mode. Download detection GeoJSON to retain it;
it can be uploaded again as a vector layer. Detection requires raster imagery and
a model trained for that imagery; execution of the bundled optical DOTA model
does not establish suitability or accuracy on SAR data.

The earlier slate/amber palette, 14 px base type, 64 px navigation rail, 380 px
desktop panel and full-bleed map are restored. Files-first navigation and compact
disclosure remain. Implementation plan: [GMD-043](layer-inspector-tasks.md).
