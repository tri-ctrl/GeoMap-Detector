/* Pixel math shared by the GIS worker and deterministic checks. No DOM state. */
(function (root) {
  "use strict";
  const BINS = 256,
    MAX_PIXELS = 16 * 1024 * 1024;
  function validateGrid(w, h) {
    if (
      !Number.isSafeInteger(w) ||
      !Number.isSafeInteger(h) ||
      w < 1 ||
      h < 1 ||
      w * h > MAX_PIXELS ||
      Math.max(w, h) > 16384
    )
      throw Error(
        "Raster exceeds detection limits (16 million pixels / 16,384 px per side). Use a smaller raster.",
      );
  }
  function histogram(values, channels, alphaIndex, nodata = []) {
    const hist = channels.map(() => ({
      min: Infinity,
      max: -Infinity,
      count: 0,
      bins: new Array(BINS).fill(0),
    }));
    const valid = (i, c) =>
      Number.isFinite(values[i + c]) &&
      (nodata[c] == null || values[i + c] !== nodata[c]);
    for (
      let i = 0;
      i < values.length;
      i += channels.length + (alphaIndex >= 0 ? 1 : 0)
    ) {
      if (alphaIndex >= 0 && !(values[i + alphaIndex] > 0)) continue;
      channels.forEach((c, k) => {
        if (valid(i, c)) {
          const h = hist[k],
            v = values[i + c];
          h.min = Math.min(h.min, v);
          h.max = Math.max(h.max, v);
          h.count++;
        }
      });
    }
    if (hist.some((h) => !h.count))
      throw Error("Raster has no valid pixels in a selected band.");
    const stride = channels.length + (alphaIndex >= 0 ? 1 : 0);
    for (let i = 0; i < values.length; i += stride) {
      if (alphaIndex >= 0 && !(values[i + alphaIndex] > 0)) continue;
      channels.forEach((c, k) => {
        if (valid(i, c)) {
          const h = hist[k];
          h.bins[
            h.max === h.min
              ? 0
              : Math.min(
                  255,
                  Math.floor(((values[i + c] - h.min) / (h.max - h.min)) * 256),
                )
          ]++;
        }
      });
    }
    return hist;
  }
  function percentile(h, p) {
    let n = 0;
    const target = Math.max(1, Math.ceil(h.count * p));
    for (let i = 0; i < 256; i++) {
      n += h.bins[i];
      if (n >= target) return h.min + ((h.max - h.min) * i) / 255;
    }
    return h.max;
  }
  function defaults(hist) {
    return {
      gamma: 1,
      ranges: hist.map((h) => [h.min, h.max === h.min ? h.min + 1 : h.max]),
    };
  }
  function auto(hist) {
    return {
      gamma: 1,
      ranges: hist.map((h) => {
        const a = percentile(h, 0.02),
          b = percentile(h, 0.98);
        return b > a ? [a, b] : [h.min, h.max > h.min ? h.max : h.min + 1];
      }),
    };
  }
  function settings(value, channels) {
    if (
      !value ||
      !Number.isFinite(value.gamma) ||
      value.gamma < 0.1 ||
      value.gamma > 5 ||
      !Array.isArray(value.ranges) ||
      value.ranges.length !== channels
    )
      throw Error("Choose valid channel limits and gamma (0.1–5).");
    if (
      value.ranges.some(
        (r) =>
          !Array.isArray(r) ||
          r.length !== 2 ||
          !r.every(Number.isFinite) ||
          r[0] >= r[1],
      )
    )
      throw Error("Each minimum must be less than its maximum.");
    return { gamma: value.gamma, ranges: value.ranges.map((r) => r.slice()) };
  }
  function render(values, w, h, channels, alphaIndex, nodata, options) {
    validateGrid(w, h);
    const opt = settings(options, channels.length),
      stride = channels.length + (alphaIndex >= 0 ? 1 : 0);
    if (values.length !== w * h * stride)
      throw Error("Raster pixel buffer is incomplete.");
    const out = new Uint8ClampedArray(w * h * 4),
      power = 1 / opt.gamma;
    for (let i = 0, p = 0; i < values.length; i += stride, p += 4) {
      if (
        (alphaIndex >= 0 && !(values[i + alphaIndex] > 0)) ||
        channels.some(
          (c) =>
            !Number.isFinite(values[i + c]) ||
            (nodata[c] != null && values[i + c] === nodata[c]),
        )
      )
        continue;
      for (let k = 0; k < 3; k++) {
        const c = channels.length === 1 ? 0 : k,
          [lo, hi] = opt.ranges[c];
        out[p + k] = Math.round(
          255 *
            Math.pow(
              Math.max(
                0,
                Math.min(1, (values[i + channels[c]] - lo) / (hi - lo)),
              ),
              power,
            ),
        );
      }
      out[p + 3] =
        alphaIndex >= 0
          ? Math.max(0, Math.min(255, Math.round(values[i + alphaIndex])))
          : 255;
    }
    return out;
  }
  const api = {
    MAX_PIXELS,
    validateGrid,
    histogram,
    percentile,
    defaults,
    auto,
    settings,
    render,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.GVLayerRaster = api;
})(typeof self !== "undefined" ? self : globalThis);
