/* On-demand, non-modal layer inspector. One owner for GIS work and cancellation. */
(function (root) {
  "use strict";
  const esc = (value) =>
    String(value ?? "—").replace(
      /[&<>"']/g,
      (ch) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[ch],
    );
  const bytes = (n) =>
    n == null
      ? "—"
      : n < 1048576
        ? (n / 1024).toFixed(1) + " KiB"
        : (n / 1048576).toFixed(1) + " MiB";
  const pretty = (n) => (Number.isFinite(n) ? Number(n.toPrecision(7)) : n);
  const facts = (items) =>
    '<dl class="layer-facts">' +
    items
      .map(
        ([key, value]) =>
          `<div><dt>${esc(key)}</dt><dd>${esc(value)}</dd></div>`,
      )
      .join("") +
    "</dl>";
  const aborted = () =>
    new DOMException("Layer operation cancelled.", "AbortError");
  const stats = { created: 0, active: 0, terminated: 0 };
  function rasterClient(onProgress, signal) {
    signal.throwIfAborted();
    const worker = new Worker(
      new URL("layer-raster-worker.js", document.baseURI),
    );
    let pending = null,
      seq = 0,
      closed = false;
    stats.created++;
    stats.active++;
    function stop(error = aborted()) {
      if (closed) return;
      closed = true;
      worker.terminate();
      stats.active--;
      stats.terminated++;
      signal.removeEventListener("abort", stop);
      if (pending) {
        clearTimeout(pending.timer);
        pending.reject(error instanceof Error ? error : aborted());
        pending = null;
      }
    }
    worker.onmessage = ({ data }) => {
      if (closed) return;
      if (data.type === "progress") {
        onProgress(data.message);
        return;
      }
      if (!pending || data.id !== pending.id) return;
      const p = pending;
      pending = null;
      clearTimeout(p.timer);
      data.type === "error"
        ? p.reject(Error(data.message))
        : p.resolve(data.result);
    };
    worker.onerror = (event) => {
      event.preventDefault();
      stop(
        Error(
          event.message ||
            "Raster worker stopped. Reopen layer details to retry.",
        ),
      );
    };
    worker.onmessageerror = () =>
      stop(Error("Raster worker returned an unreadable result."));
    signal.addEventListener("abort", stop, { once: true });
    return {
      call(action, payload = {}) {
        if (closed || signal.aborted) return Promise.reject(aborted());
        if (pending)
          return Promise.reject(
            Error("Wait for the raster operation to finish."),
          );
        return new Promise((resolve, reject) => {
          const id = ++seq;
          pending = {
            id,
            resolve,
            reject,
            timer: setTimeout(
              () =>
                stop(
                  Error("Raster operation timed out. Reopen details to retry."),
                ),
              180000,
            ),
          };
          worker.postMessage({ type: "command", id, action, ...payload });
        });
      },
      close: stop,
    };
  }
  function create({ models, runDetection }) {
    const panel = document.createElement("aside");
    panel.id = "layerDetails";
    panel.className = "layer-inspector";
    panel.hidden = true;
    panel.tabIndex = -1;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "false");
    panel.setAttribute("aria-labelledby", "layerDetailsTitle");
    document.body.appendChild(panel);
    const $ = (q) => panel.querySelector(q);
    let subject,
      owner,
      client,
      info,
      settings,
      bands,
      busy = false,
      returnFocus,
      renderTimer,
      removeEntryListener,
      epoch = 0;
    const current = (n) => n === epoch && !owner?.signal.aborted;
    const status = (message, error = false) => {
      if (!$("#layerStatus")) return;
      $("#layerStatus").textContent = message;
      $("#layerStatus").dataset.error = String(error);
    };
    function controls(value) {
      busy = value;
      panel
        .querySelectorAll("[data-work]")
        .forEach((el) => (el.disabled = value));
      $("#layerStop").hidden = !value;
    }
    function close() {
      epoch++;
      removeEntryListener?.();
      removeEntryListener = null;
      clearTimeout(renderTimer);
      owner?.abort();
      client?.close();
      client = null;
      subject = null;
      panel.hidden = true;
      const target = returnFocus?.isConnected
        ? returnFocus
        : document.querySelector('.rail [aria-selected="true"]');
      target?.focus({ preventScroll: true });
    }
    const escape = (event) => {
      if (event.key === "Escape" && !panel.hidden) {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    };
    panel.addEventListener("keydown", escape);
    document.addEventListener("keydown", escape);
    async function operation(task) {
      if (busy) return;
      const n = epoch;
      controls(true);
      try {
        await task(n);
      } catch (error) {
        if (current(n) && error.name !== "AbortError") {
          status(error.message, true);
          if (!info && subject?.file.kind === "raster") {
            client?.close();
            client = null;
            $("#layerRetry").hidden = false;
          }
        }
      } finally {
        if (current(n)) controls(false);
      }
    }
    function readSettings() {
      return {
        gamma: Number($("#layerGamma").value),
        ranges: [...panel.querySelectorAll("[data-channel]")].map((el) => [
          el.querySelector("[data-min]").valueAsNumber,
          el.querySelector("[data-max]").valueAsNumber,
        ]),
      };
    }
    function chart(h, color) {
      const top = Math.max(...h.bins, 1),
        path = h.bins
          .map((v, i) => `${i ? "L" : "M"}${i} ${62 - (v / top) * 56}`)
          .join(" ");
      return `<svg class="layer-histogram" viewBox="0 0 256 64" role="img" aria-label="${esc(color)} histogram, ${h.count.toLocaleString()} sampled valid pixels"><path d="${path}L255 64H0Z" fill="${color}" fill-opacity=".35" stroke="${color}" stroke-width="1"/></svg>`;
    }
    function renderControls() {
      const labels = bands.length === 1 ? ["Gray"] : ["Red", "Green", "Blue"],
        colors =
          bands.length === 1
            ? ["var(--fg)"]
            : ["#d65f57", "#36a371", "#388ed4"];
      $("#layerHistogram").innerHTML = info.hist
        .map(
          (h, i) =>
            `<div class="hist-channel" data-channel="${i}"><div class="row"><b>${labels[i]}</b><span class="hint">Band ${bands[i]} · ${h.count.toLocaleString()} pixels</span></div>${chart(h, colors[i])}<div class="hist-limits"><label>Min<input data-work data-min type="number" step="any" value="${settings.ranges[i][0]}" aria-label="${labels[i]} minimum"></label><label>Max<input data-work data-max type="number" step="any" value="${settings.ranges[i][1]}" aria-label="${labels[i]} maximum"></label></div><div class="hist-sliders"><input data-work data-lower type="range" min="${h.min}" max="${h.max > h.min ? h.max : h.min + 1}" step="${(h.max - h.min || 1) / 255}" value="${settings.ranges[i][0]}" aria-label="${labels[i]} lower histogram limit"><input data-work data-upper type="range" min="${h.min}" max="${h.max > h.min ? h.max : h.min + 1}" step="${(h.max - h.min || 1) / 255}" value="${settings.ranges[i][1]}" aria-label="${labels[i]} upper histogram limit"></div></div>`,
        )
        .join("");
      $("#layerGamma").value = settings.gamma;
      $("#layerGammaValue").value = settings.gamma;
      panel.querySelectorAll("[data-channel]").forEach((el) => {
        for (const [slider, number] of [
          ["lower", "min"],
          ["upper", "max"],
        ])
          el.querySelector("[data-" + slider + "]").oninput = () => {
            el.querySelector("[data-" + number + "]").value = pretty(
              Number(el.querySelector("[data-" + slider + "]").value),
            );
            schedule();
          };
        el.querySelectorAll("input[type=number]").forEach(
          (input) =>
            (input.oninput = () => {
              const slider = el.querySelector(
                input.hasAttribute("data-min")
                  ? "[data-lower]"
                  : "[data-upper]",
              );
              slider.value = input.value;
              schedule();
            }),
        );
      });
    }
    function schedule() {
      status("Updating render…");
      clearTimeout(renderTimer);
      renderTimer = setTimeout(() => apply(), 250);
    }
    async function ensureRaster(n) {
      if (client) return;
      const mine = rasterClient(
        (message) => current(n) && status(message),
        owner.signal,
      );
      client = mine;
      const blob = await subject.readArtifact("data", owner.signal);
      if (!current(n)) throw aborted();
      const initial = await mine.call("init", { blob });
      if (!current(n)) throw aborted();
      info = initial;
      bands = initial.bands;
      settings = initial.settings;
      if (subject.entry.renderState) {
        const saved = subject.entry.renderState;
        if (JSON.stringify(saved.bands) !== JSON.stringify(bands)) {
          const selected = await mine.call("bands", { bands: saved.bands });
          info = { ...initial, ...selected };
          bands = selected.bands;
        }
        settings = structuredClone(saved.settings);
      }
    }
    async function apply() {
      return operation(async (n) => {
        await ensureRaster(n);
        const next = readSettings(),
          result = await client.call("render", { settings: next });
        if (!current(n)) return;
        settings = next;
        subject.render(
          result.blob,
          result.size,
          { settings: structuredClone(settings), bands: bands.slice() },
          result.bounds,
        );
        status("Render updated");
      });
    }
    async function raster(n) {
      await ensureRaster(n);
      if (!current(n)) return;
      const meta = info.metadata;
      $("#layerRasterFacts").innerHTML =
        facts([
          [
            "Dimensions",
            `${meta.width.toLocaleString()} × ${meta.height.toLocaleString()}`,
          ],
          ["Bands", meta.bands.length],
          ["Driver", meta.driver],
          [
            "Analysis grid",
            `${meta.grid.width.toLocaleString()} × ${meta.grid.height.toLocaleString()} px`,
          ],
        ]) +
        `<details><summary>Coordinate system</summary><pre>${esc(meta.crs)}</pre></details><details><summary>Band metadata</summary>${facts(meta.bands.map((b) => ["Band " + b.band, [b.color, b.type, b.nodata != null ? "NoData " + b.nodata : null, b.description].filter(Boolean).join(" · ")]))}</details><details><summary>Raster metadata</summary><pre>${esc(JSON.stringify(meta, null, 2))}</pre></details>`;
      $("#layerRenderBody").hidden = false;
      $("#layerSample").textContent =
        `Sample · ${info.size[0].toLocaleString()} × ${info.size[1].toLocaleString()} px`;
      $("#layerAnalysisSize").textContent =
        `Source resolution · ${meta.grid.width.toLocaleString()} × ${meta.grid.height.toLocaleString()} px · EPSG:3857`;
      const available = meta.bands.filter((b) => b.color !== "Alpha"),
        options = available
          .map(
            (b) =>
              `<option value="${b.band}">Band ${b.band}${b.color ? " · " + esc(b.color) : ""}</option>`,
          )
          .join("");
      $("#layerBandMode").value = bands.length === 1 ? "gray" : "rgb";
      $("#layerBandMode").querySelector("[value=rgb]").disabled =
        available.length < 3;
      $("#layerBands").innerHTML = [0, 1, 2]
        .map(
          (i) =>
            `<select data-work data-band="${i}" aria-label="${["Red or gray", "Green", "Blue"][i]} band" ${i >= bands.length ? "hidden" : ""}>${options}</select>`,
        )
        .join("");
      [...$("#layerBands").children].forEach(
        (el, i) =>
          (el.value =
            bands[i] || available[Math.min(i, available.length - 1)].band),
      );
      renderControls();
      $("#layerRetry").hidden = true;
      status("");
    }
    function vector() {
      const fc = subject.entry.fc,
        types = {},
        fields = new Set();
      for (const f of fc?.features || []) {
        types[f.geometry?.type || "No geometry"] =
          (types[f.geometry?.type || "No geometry"] || 0) + 1;
        Object.keys(f.properties || {}).forEach((k) => fields.add(k));
      }
      $("#layerVectorFacts").innerHTML =
        facts([
          ["Features", fc?.features.length ?? subject.file.feature_count ?? 0],
          ["CRS", "EPSG:4326"],
          [
            "Geometry",
            Object.entries(types)
              .map(([k, v]) => `${k} (${v})`)
              .join(", "),
          ],
          ["Fields", fields.size],
        ]) +
        `<details><summary>Attribute fields</summary><pre>${esc([...fields].join("\n") || "None")}</pre></details><details><summary>Attributes · first 20 features</summary><pre>${esc(
          JSON.stringify(
            fc?.features.slice(0, 20).map((f) => f.properties),
            null,
            2,
          ),
        )}</pre></details>`;
    }
    async function open(next, trigger) {
      close();
      subject = next;
      returnFocus = trigger;
      owner = new AbortController();
      const n = ++epoch;
      busy = false;
      info = null;
      settings = null;
      bands = null;
      if (subject.entry.owner) {
        const signal = subject.entry.owner.signal;
        signal.addEventListener("abort", close, { once: true });
        removeEntryListener = () => signal.removeEventListener("abort", close);
      }
      const { row, file, entry } = subject,
        isRaster = file.kind === "raster",
        isVector = file.kind === "vector";
      panel.innerHTML = `<header class="layer-inspector-header"><div><span class="label">Layer details · ${esc(file.kind)}</span><h2 id="layerDetailsTitle">${esc(file.name)}</h2></div><button class="icon-btn" id="layerClose" aria-label="Close layer details" title="Close">✕</button></header><div class="layer-inspector-body"><div class="row"><button class="btn" id="layerZoom">Zoom to layer</button><button class="btn" id="layerDownload">Download</button><button class="btn" data-work id="layerRetry" hidden>Retry</button><button class="btn" id="layerStop" hidden>Stop</button></div><p class="hint layer-status" id="layerStatus" role="status" aria-live="polite"></p><details open><summary>Details</summary>${facts(
        [
          ["Source", row.name],
          ["Original size", bytes(row.size)],
          ["Status", row.status],
          [
            "Added",
            row.created_at
              ? new Date(
                  typeof row.created_at === "number"
                    ? row.created_at * 1000
                    : row.created_at,
                ).toLocaleString()
              : "—",
          ],
          ["Attempt", row.attempt],
          [
            "Output size",
            bytes(file.artifacts?.find((a) => a.role === "data")?.size),
          ],
        ],
      )}${file.bbox ? facts(file.bbox.map((v, i) => [["West", "South", "East", "North"][i], Number(v).toFixed(7)])) : ""}<div id="layerRasterFacts"></div><div id="layerVectorFacts"></div><details><summary>File metadata</summary><pre>${esc(JSON.stringify({ upload_id: row.id, ...file }, null, 2))}</pre></details></details>
   ${isRaster ? `<details open id="layerRender"><summary>Render</summary><div id="layerRenderBody" hidden><div class="row"><select id="layerBandMode" data-work aria-label="Render mode"><option value="gray">Grayscale</option><option value="rgb">RGB</option></select></div><div class="layer-band-selects" id="layerBands"></div><p class="hint" id="layerSample"></p><div id="layerHistogram"></div><label class="layer-gamma">Gamma <output id="layerGammaValue">1</output><input data-work id="layerGamma" type="range" min=".1" max="5" step=".05" value="1"></label><div class="row"><button class="btn" data-work id="layerAuto">Auto · 2–98%</button><button class="btn" data-work id="layerReset">Reset</button><button class="btn primary" data-work id="layerApply">Apply</button></div></div></details>` : ""}
   ${isVector ? `<details open><summary>Render</summary><label class="row">Color<input id="layerColor" type="color" value="${esc(entry.color)}"></label></details>` : ""}
   <details open><summary>Detection</summary>${isRaster ? `<div class="sec"><label class="label" for="layerModel">Model</label><select id="layerModel" data-work></select><label class="label" for="layerConfidence">Confidence</label><div class="row"><input id="layerConfidence" data-work type="range" min=".05" max=".95" step=".05" value=".3"><output id="layerConfidenceValue">0.30</output></div><p class="hint" id="layerAnalysisSize"></p><p class="hint">Use a model trained for this imagery. Detection uses the selected bands and render limits.</p><button class="btn primary wide" data-work id="layerDetect">Run detection</button><div class="layer-detection-results" id="layerDetectionResults"></div></div>` : `<p class="hint">Object detection requires a georeferenced raster layer.</p>`}</details></div>`;
      panel.hidden = false;
      $("#layerClose").onclick = close;
      $("#layerZoom").onclick = () =>
        Promise.resolve(subject.zoom()).catch((error) =>
          status(error.message, true),
        );
      $("#layerZoom").disabled = !file.bbox;
      $("#layerDownload").onclick = () =>
        Promise.resolve(subject.download()).catch((error) =>
          status(error.message, true),
        );
      $("#layerStop").onclick = () => {
        owner.abort();
        status("Stopped. Reopen details to continue.");
        controls(true);
        $("#layerStop").hidden = true;
      };
      $("#layerRetry").onclick = () => operation((n) => raster(n));
      panel.focus({ preventScroll: true });
      if (isVector) {
        vector();
        $("#layerColor").oninput = () => subject.color($("#layerColor").value);
      }
      if (!isRaster) return;
      const choices = models();
      $("#layerModel").innerHTML =
        choices
          .map((m) => `<option value="${esc(m.key)}">${esc(m.label)}</option>`)
          .join("") || '<option value="">No browser model available</option>';
      $("#layerConfidence").oninput = () =>
        ($("#layerConfidenceValue").value = Number(
          $("#layerConfidence").value,
        ).toFixed(2));
      $("#layerGamma").oninput = () => {
        $("#layerGammaValue").value = $("#layerGamma").value;
        schedule();
      };
      $("#layerApply").onclick = apply;
      $("#layerAuto").onclick = () => {
        settings = structuredClone(info.auto);
        renderControls();
        apply();
      };
      $("#layerReset").onclick = () => {
        settings = structuredClone(info.settings);
        renderControls();
        apply();
      };
      async function changeBands() {
        return operation(async (n) => {
          const count = $("#layerBandMode").value === "gray" ? 1 : 3;
          const selected = [...$("#layerBands").children]
            .slice(0, count)
            .map((el) => Number(el.value));
          const result = await client.call("bands", { bands: selected });
          if (!current(n)) return;
          info = { ...info, ...result };
          bands = result.bands;
          settings = result.settings;
          [...$("#layerBands").children].forEach(
            (el, i) => (el.hidden = i >= count),
          );
          renderControls();
          const image = await client.call("render", { settings });
          if (current(n))
            subject.render(
              image.blob,
              image.size,
              { settings: structuredClone(settings), bands: bands.slice() },
              image.bounds,
            );
        });
      }
      $("#layerBandMode").onchange = changeBands;
      $("#layerBands").onchange = changeBands;
      $("#layerDetect").onclick = () =>
        operation(async (n) => {
          clearTimeout(renderTimer);
          subject.checkDetection?.();
          if (!$("#layerModel").value)
            throw Error(
              "Choose or load an ONNX model in Detect, then reopen these details.",
            );
          await ensureRaster(n);
          const render = readSettings(),
            modelKey = $("#layerModel").value,
            conf = Number($("#layerConfidence").value),
            input = await client.call("input", { settings: render });
          client.close();
          client = null;
          if (!current(n)) return;
          status("Loading detection model…");
          const result = await runDetection({
            input,
            modelKey,
            conf,
            render,
            layerId: entry.id,
            uploadId: row.id,
            fileId: file.id,
            signal: owner.signal,
            onProgress: (f) =>
              current(n) && status(`Detecting · ${Math.round(f * 100)}%`),
          });
          if (!current(n)) return;
          $("#layerDetectionResults").innerHTML =
            `<b>${result.total.toLocaleString()} ${result.total === 1 ? "object" : "objects"}</b><button class="btn" id="layerDetectionDownload">GeoJSON</button><span class="hint">Download to keep this run.</span>`;
          $("#layerDetectionDownload").onclick = () =>
            subject.saveResult(result);
          await subject.detected(result);
          if (!current(n)) return;
          $("#layerDetectionResults .hint").textContent='Results are in Map layers. Download to keep this run.';
          status("Detection complete");
        });
      await operation(async (n) => raster(n));
    }
    return {
      open,
      close,
      dispose() {
        close();
        document.removeEventListener("keydown", escape);
        panel.remove();
      },
      isOpen: (id) => !panel.hidden && subject?.entry.id === id,
    };
  }
  root.GVLayerDetails = {
    create,
    rasterClient,
    diagnostics: () => ({ ...stats }),
  };
})(window);
