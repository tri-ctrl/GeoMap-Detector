/* One inspector owns this worker. All GIS allocations die when it closes. */
"use strict";
importScripts("layer-raster.js");
let G, source, projected, metadata, sample, selection;
const opened = [];
const progress = (message) => postMessage({ type: "progress", message });
async function open(path) {
  const ds = (await G.open(path)).datasets[0];
  if (!ds) throw Error("Raster could not be opened.");
  opened.push(ds);
  return ds;
}
async function initialize(blob) {
  if (!(blob instanceof Blob) || blob.size > 128 * 1048576)
    throw Error("Raster analysis supports processed TIFFs up to 128 MiB.");
  progress("Reading raster metadata…");
  importScripts("vendor/ingestion/gdal3.js?v=2.8.1");
  self.onmessage = null;
  G = await initGdalJs({
    path: new URL("vendor/ingestion/", location.href).href,
    paths: {
      wasm: "gdal3WebAssembly.wasm?v=2.8.1",
      data: "gdal3WebAssembly.data?v=2.8.1",
    },
    useWorker: false,
    env: { GDAL_CACHEMAX: "32", GDAL_NUM_THREADS: "1" },
    logHandler: () => {},
    errorHandler: () => {},
  });
  importScripts("vendor/ingestion/geotiff.js?v=3.0.5");
  source = await open([new File([blob], "layer.tif")]);
  const info = await G.getInfo(source),
    detail = source.info || (await G.gdalinfo(source));
  if (!info.projectionWkt)
    throw Error("Processed raster has no coordinate reference system.");
  if (
    info.bandCount > 32 ||
    info.width * info.height * info.bandCount * 8 > 512 * 1048576
  )
    throw Error("Raster analysis exceeds the 512 MiB decoded-data limit.");
  metadata = {
    width: info.width,
    height: info.height,
    crs: info.projectionWkt,
    bands: (detail.bands || []).map((b) => ({
      ...b,
      band: b.band,
      type: b.type,
      color: b.colorInterpretation,
      nodata: b.noDataValue,
      description: b.description || null,
    })),
    driver: detail.driverLongName || detail.driverShortName,
    geoTransform: detail.geoTransform,
    metadata: detail.metadata || {},
  };
  const warped = await G.gdalwarp(
    source,
    [
      "-of",
      "VRT",
      "-t_srs",
      "EPSG:3857",
      "-dstalpha",
      "-wo",
      "DST_ALPHA_MAX=255",
      "-r",
      "bilinear",
      "-wm",
      "32",
    ],
    "analysis-grid",
  );
  projected = await open(warped.local);
  const grid = await G.getInfo(projected),
    d = projected.info || (await G.gdalinfo(projected)),
    gt = d.geoTransform;
  if (
    !gt ||
    gt.length !== 6 ||
    !gt.every(Number.isFinite) ||
    gt[1] <= 0 ||
    gt[5] >= 0 ||
    gt[2] ||
    gt[4]
  )
    throw Error("Raster warp did not produce a north-up grid.");
  const unmerc = (x, y) => [
      ((x / 6378137) * 180) / Math.PI,
      ((2 * Math.atan(Math.exp(y / 6378137)) - Math.PI / 2) * 180) / Math.PI,
    ],
    sw = unmerc(gt[0], gt[3] + grid.height * gt[5]),
    ne = unmerc(gt[0] + grid.width * gt[1], gt[3]);
  metadata.grid = {
    width: grid.width,
    height: grid.height,
    transform: gt,
    crs: "EPSG:3857",
    bounds: [...sw, ...ne],
  };
  metadata.alpha = (d.bands || []).find(
    (b) => b.colorInterpretation === "Alpha",
  )?.band;
  const available = metadata.bands
      .filter((b) => b.color !== "Alpha")
      .map((b) => b.band),
    rgb = ["Red", "Green", "Blue"].map(
      (color) => metadata.bands.find((b) => b.color === color)?.band,
    );
  selection = rgb.every(Boolean)
    ? rgb
    : available.length >= 3
      ? available.slice(0, 3)
      : available.slice(0, 1);
  if (!selection.length) throw Error("No image bands were found.");
}
async function read(full, bands) {
  const grid = metadata.grid;
  if (full) GVLayerRaster.validateGrid(grid.width, grid.height);
  const available = metadata.bands
    .filter((b) => b.color !== "Alpha")
    .map((b) => b.band);
  if (
    !Array.isArray(bands) ||
    ![1, 3].includes(bands.length) ||
    bands.some((b) => !available.includes(b))
  )
    throw Error("Choose one gray band or three RGB bands.");
  const scale = full
    ? 1
    : Math.min(1, 2048 / Math.max(grid.width, grid.height));
  const w = Math.max(1, Math.round(grid.width * scale)),
    h = Math.max(1, Math.round(grid.height * scale));
  const selected = [...bands, ...(metadata.alpha ? [metadata.alpha] : [])];
  // Reuse the same MEMFS pathname so changing bands cannot accumulate files.
  const path = await G.gdal_translate(
    projected,
    [
      "-of",
      "GTiff",
      "-ot",
      "Float32",
      "-co",
      "COMPRESS=NONE",
      "-outsize",
      String(w),
      String(h),
      ...selected.flatMap((b) => ["-b", String(b)]),
    ],
    "pixels",
  );
  const bytes = await G.getFileBytes(path),
    tiff = await GeoTIFF.fromArrayBuffer(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    );
  try {
    const image = await tiff.getImage(),
      values = await image.readRasters({ interleave: true });
    return {
      values,
      w,
      h,
      channels: bands.map((_, i) => i),
      alphaIndex: metadata.alpha ? bands.length : -1,
      // GDAL's destination alpha combines nodata across source bands. A valid
      // RGB pixel may contain a zero channel; do not mask it a second time.
      nodata: bands.map((b) =>
        metadata.alpha
          ? null
          : (metadata.bands.find((v) => v.band === b)?.nodata ?? null),
      ),
    };
  } finally {
    await tiff.close();
  }
}
async function png(data, options) {
  const pixels = GVLayerRaster.render(
      data.values,
      data.w,
      data.h,
      data.channels,
      data.alphaIndex,
      data.nodata,
      options,
    ),
    canvas = new OffscreenCanvas(data.w, data.h);
  try {
    canvas
      .getContext("2d")
      .putImageData(new ImageData(pixels, data.w, data.h), 0, 0);
    return await canvas.convertToBlob({ type: "image/png" });
  } finally {
    canvas.width = canvas.height = 1;
  }
}
function defaults(hist) {
  const value = GVLayerRaster.defaults(hist);
  selection.forEach((band, i) => {
    if (metadata.bands.find((b) => b.band === band)?.type === "Byte")
      value.ranges[i] = [0, 255];
  });
  return value;
}
async function handle({ data }) {
  if (data?.type !== "command") return;
  self.onmessage = null;
  try {
    let result,
      transfer = [];
    if (data.action === "init") {
      await initialize(data.blob);
      sample = await read(false, selection);
      const hist = GVLayerRaster.histogram(
        sample.values,
        sample.channels,
        sample.alphaIndex,
        sample.nodata,
      );
      result = {
        metadata,
        bands: selection,
        hist,
        size: [sample.w, sample.h],
        settings: defaults(hist),
        auto: GVLayerRaster.auto(hist),
      };
    } else if (data.action === "bands") {
      selection = data.bands;
      sample = await read(false, selection);
      const hist = GVLayerRaster.histogram(
        sample.values,
        sample.channels,
        sample.alphaIndex,
        sample.nodata,
      );
      result = {
        hist,
        bands: selection,
        size: [sample.w, sample.h],
        settings: defaults(hist),
        auto: GVLayerRaster.auto(hist),
      };
    } else if (data.action === "render") {
      result = {
        blob: await png(sample, data.settings),
        size: [sample.w, sample.h],
        bounds: metadata.grid.bounds,
      };
    } else if (data.action === "input") {
      GVLayerRaster.settings(data.settings, selection.length);
      progress("Reading source-resolution raster…");
      const full = await read(true, selection),
        pixels = GVLayerRaster.render(
          full.values,
          full.w,
          full.h,
          full.channels,
          full.alphaIndex,
          full.nodata,
          data.settings,
        );
      result = {
        pixels,
        w: full.w,
        h: full.h,
        transform: metadata.grid.transform,
        bands: selection,
      };
      transfer = [pixels.buffer];
    } else throw Error("Unknown raster operation.");
    postMessage({ type: "result", id: data.id, result }, transfer);
  } catch (error) {
    postMessage({
      type: "error",
      id: data.id,
      message: String(
        error?.message || error?.[0]?.message || "Raster analysis failed.",
      ).slice(0, 700),
    });
  } finally {
    self.onmessage = handle;
  }
}
self.onmessage = handle;
