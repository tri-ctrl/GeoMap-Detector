const test = require("node:test"),
  assert = require("node:assert/strict"),
  vm = require("node:vm"),
  fs = require("node:fs"),
  path = require("node:path");
const R = require("../frontend/layer-raster.js");
test("histogram excludes nodata, non-finite samples and alpha-masked pixels per channel", () => {
  const values = new Float32Array([
    0,
    255,
    10,
    255,
    100,
    100,
    30,
    255,
    -999,
    50,
    NaN,
    255,
    999,
    999,
    999,
    0,
  ]);
  const h = R.histogram(values, [0, 1, 2], 3, [-999, null, null]);
  assert.deepEqual(
    h.map((v) => [v.min, v.max, v.count]),
    [
      [0, 100, 2],
      [50, 255, 3],
      [10, 30, 2],
    ],
  );
  assert.deepEqual(
    h.map((v) => v.bins.reduce((a, b) => a + b, 0)),
    [2, 3, 2],
  );
  const out = R.render(values, 4, 1, [0, 1, 2], 3, [-999, null, null], {
    gamma: 1,
    ranges: [
      [0, 100],
      [0, 255],
      [10, 30],
    ],
  });
  assert.deepEqual(
    [...out],
    [0, 255, 0, 255, 255, 100, 255, 255, 0, 0, 0, 0, 0, 0, 0, 0],
  );
});
test("stretch clamps channel limits, applies gamma and repeats grayscale without changing source", () => {
  const values = new Float32Array([0, 25, 50, 75, 100]),
    original = values.slice();
  assert.deepEqual(
    [
      ...R.render(values, 5, 1, [0], -1, [], { gamma: 1, ranges: [[25, 75]] }),
    ].filter((_, i) => i % 4 === 0),
    [0, 0, 128, 255, 255],
  );
  const gamma = R.render(values, 5, 1, [0], -1, [], {
    gamma: 2,
    ranges: [[0, 100]],
  });
  assert.equal(gamma[4], 128);
  assert.equal(gamma[5], 128);
  assert.deepEqual(values, original);
  assert.throws(
    () => R.render(values, 5, 1, [0], -1, [], { gamma: 1, ranges: [[1, 1]] }),
    /minimum/,
  );
  assert.throws(() => R.settings({ gamma: 0, ranges: [[0, 1]] }, 1), /gamma/);
  assert.throws(() => R.validateGrid(17000, 1), /limits/);
  assert.throws(() => R.validateGrid(4097, 4096), /limits/);
});
test("flat rasters retain a usable range and empty rasters fail explicitly", () => {
  const h = R.histogram(new Float32Array([12, 12, 12]), [0], -1);
  assert.deepEqual(R.defaults(h).ranges, [[12, 13]]);
  assert.deepEqual(R.auto(h).ranges, [[12, 13]]);
  assert.throws(
    () => R.histogram(new Float32Array([NaN]), [0], -1),
    /no valid/,
  );
});

test("partial alpha remains partial after stretching", () => {
  assert.deepEqual(
    [
      ...R.render(new Float32Array([50, 128]), 1, 1, [0], 1, [], {
        gamma: 1,
        ranges: [[0, 100]],
      }),
    ],
    [128, 128, 128, 128],
  );
});
function engine() {
  const state = { requests: 0, disposed: 0, inputs: [] };
  const c = vm.createContext({
    console,
    performance,
    setTimeout,
    clearTimeout,
    AbortController,
    DOMException,
    URL,
    Blob,
    Uint8Array,
    Uint8ClampedArray,
    Float32Array,
    fetch() {
      state.requests++;
      throw Error("Uploaded layers must not acquire tiles");
    },
    ort: {
      Tensor: class {
        constructor(type, data, dims) {
          this.data = data;
          this.dims = dims;
          state.inputs.push(this);
        }
        dispose() {
          state.disposed++;
        }
      },
    },
  });
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "../frontend/engine.js"), "utf8"),
    c,
  );
  return { E: c.GVEngine, state };
}
const input = () => ({
  w: 32,
  h: 16,
  pixels: new Uint8ClampedArray(32 * 16 * 4).fill(255),
  transform: [1000, 2, 0, 2000, 0, -3],
  bands: [1],
});
const model = {
  key: "fixture",
  imgsz: 32,
  names: ["plane"],
  provider: "fixture",
  fingerprint: "test",
  session: {
    inputNames: ["images"],
    outputNames: ["output"],
    async run() {
      return {
        output: {
          dims: [1, 6, 1],
          data: new Float32Array([8, 8, 8, 4, 0.9, 0]),
          dispose() {},
        },
      };
    },
  },
};
test("uploaded detection executes real sliding inference and geographic projection without Esri acquisition", async () => {
  const { E, state } = engine(),
    source = input(),
    result = await E.processLayer(source, model, {
      layerId: "file:layer",
      uploadId: "u",
      fileId: "f",
      runId: "run1",
      conf: 0.3,
      render: { gamma: 1, ranges: [[0, 255]] },
    });
  assert.equal(result.total, 1);
  assert.equal(state.requests, 0);
  assert.equal(state.inputs.length, 1);
  assert.equal(state.disposed, 1);
  assert.equal(state.inputs[0].data[0], 1);
  assert.equal(
    state.inputs[0].data[32 * 16],
    0,
    "Rows outside the source are zero padded",
  );
  const f = result.fc.features[0];
  assert.equal(f.properties.source, "Uploaded layer");
  assert.equal(f.properties.source_upload_id, "u");
  assert.equal(f.properties.aoi_id, undefined);
  assert.equal(f.properties.class, "aircraft");
  const [expectedX, expectedY] = E.unmerc(1008, 1982);
  assert.ok(
    f.geometry.coordinates[0].some(
      ([x, y]) =>
        Math.abs(x - expectedX) < 1e-7 && Math.abs(y - expectedY) < 1e-7,
    ),
  );
  assert.match(f.id, /run1/);
  assert.equal(E.diagnostics().allocations.activeOperations.length, 0);
});

test("small uploads infer despite chip padding and nodata centers never become detections", async () => {
  const { E, state } = engine();
  const small = {
    ...input(),
    w: 8,
    h: 8,
    pixels: new Uint8ClampedArray(8 * 8 * 4).fill(255),
  };
  const tinyModel = {
    ...model,
    imgsz: 1024,
    session: {
      ...model.session,
      async run() {
        return {
          output: {
            dims: [1, 6, 1],
            data: new Float32Array([4, 4, 4, 4, 0.9, 0]),
            dispose() {},
          },
        };
      },
    },
  };
  const result = await E.processLayer(small, tinyModel, {
    layerId: "tiny",
    runId: "test",
  });
  assert.equal(result.total, 1);
  assert.equal(state.inputs.length, 1);
  const masked = input();
  masked.pixels[(8 * masked.w + 8) * 4 + 3] = 0;
  assert.equal(
    (await E.processLayer(masked, model, { layerId: "masked", runId: "test" }))
      .total,
    0,
  );
});
test("uploaded inference rejects invalid grids and drains cancellation and tensors", async () => {
  const { E, state } = engine();
  await assert.rejects(
    E.processLayer({ ...input(), transform: [0, 1, 0.5, 1, 0, -1] }, model),
    /north-up/,
  );
  const controller = new AbortController();
  const cancelling = {
    ...model,
    session: {
      ...model.session,
      async run() {
        controller.abort();
        return {
          output: {
            dispose() {
              state.disposed++;
            },
          },
        };
      },
    },
  };
  await assert.rejects(
    E.processLayer(input(), cancelling, { signal: controller.signal }),
    { name: "AbortError" },
  );
  assert.equal(state.disposed, 2);
  assert.equal(E.diagnostics().allocations.activeOperations.length, 0);
});
