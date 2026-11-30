const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path");
module.exports = async ({ page, evaluate, until, press, raster, vector }) => {
  const screens = path.resolve(__dirname, "../../outputs/layer-details");
  fs.mkdirSync(screens, { recursive: true });
  async function click(selector) {
    await press(`document.querySelector(${JSON.stringify(selector)})`);
  }
  if (!(await evaluate(`(${vector}).open`)))
    await press(`(${vector}).querySelector('summary')`);
  await press(`(${vector}).querySelector('[data-action=details]')`);
  await until(
    "document.querySelector('#layerDetails')&&!document.querySelector('#layerDetails').hidden",
  );
  assert.match(
    await evaluate("document.querySelector('#layerVectorFacts').textContent"),
    /Geometry.*Point.*LineString.*Polygon/,
  );
  await evaluate(
    "document.querySelector('#layerColor').value='#ff6600';document.querySelector('#layerColor').dispatchEvent(new Event('input',{bubbles:true}))",
  );
  assert.equal(
    await evaluate("document.querySelector('#layerDetect')===null"),
    true,
  );
  await click("#layerClose");
  if (!(await evaluate(`(${raster}).open`)))
    await press(`(${raster}).querySelector('summary')`);
  await press(`(${raster}).querySelector('[data-action=details]')`);
  await until(
    "document.querySelector('#layerDetails')&&!document.querySelector('#layerDetails').hidden&&document.querySelector('#layerRenderBody')&&!document.querySelector('#layerRenderBody').hidden&&!document.querySelector('#layerApply').disabled",
    180000,
  );
  assert.equal(
    await evaluate("document.querySelectorAll('.layer-histogram').length"),
    3,
  );
  assert.match(
    await evaluate("document.querySelector('#layerRasterFacts').textContent"),
    /Dimensions.*Bands.*Analysis grid/,
  );
  const original = await evaluate(
    "window.__fileViewer.imageryLayers.get(__fileViewer.imageryLayers.length-1).imageryProvider.requestImage.toString()",
  );
  const pixelHash = `(async()=>{const image=document.querySelector('.leaflet-image-layer'),blob=await(await fetch(image.src)).blob(),bitmap=await createImageBitmap(blob),canvas=new OffscreenCanvas(bitmap.width,bitmap.height);try{canvas.getContext('2d').drawImage(bitmap,0,0);return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data))).join(',');}finally{bitmap.close();canvas.width=canvas.height=1;}})()`;
  await click("#layerApply");
  await until(
    "document.querySelector('#layerStatus').textContent==='Render updated'&&!document.querySelector('#layerApply').disabled",
  );
  const baseHash = await evaluate(pixelHash);
  await evaluate(
    "document.querySelector('#layerGamma').value='2';document.querySelector('#layerGamma').dispatchEvent(new Event('input',{bubbles:true}))",
  );
  await until(
    "document.querySelector('#layerStatus').textContent==='Render updated'",
    60000,
  );
  assert.equal(
    await evaluate("document.querySelector('#layerGamma').value"),
    "2",
  );
  assert.notEqual(
    await evaluate(pixelHash),
    baseHash,
    "Gamma must change actual raster pixels",
  );
  await click("#layerAuto");
  await until(
    "document.querySelector('#layerStatus').textContent==='Render updated'&&!document.querySelector('#layerAuto').disabled",
  );
  await evaluate(
    "document.querySelector('[data-min]').value=document.querySelector('[data-max]').value;document.querySelector('#layerApply').click()",
  );
  await until("document.querySelector('#layerStatus').dataset.error==='true'");
  assert.match(
    await evaluate("document.querySelector('#layerStatus').textContent"),
    /minimum/,
  );
  await click("#layerReset");
  await until(
    "document.querySelector('#layerStatus').textContent==='Render updated'&&!document.querySelector('#layerReset').disabled",
  );
  await evaluate(
    "document.querySelector('#layerBandMode').value='gray';document.querySelector('#layerBandMode').dispatchEvent(new Event('change'))",
  );
  await until(
    "document.querySelectorAll('.layer-histogram').length===1&&!document.querySelector('#layerApply').disabled",
  );
  await evaluate(
    "document.querySelector('#layerBandMode').value='rgb';document.querySelector('#layerBandMode').dispatchEvent(new Event('change'))",
  );
  await until(
    "document.querySelectorAll('.layer-histogram').length===3&&!document.querySelector('#layerApply').disabled",
  );
  await evaluate(
    `(()=>{const create=GVProcessing.create;GVProcessing.create=async options=>{const runner=await create(options),process=runner.processLayer.bind(runner);runner.processLayer=async(input,opts)=>{window.__layerInput={w:input.w,h:input.h,transform:input.transform};return window.__layerResult=await process(input,opts);};return runner;};})()`,
  );
  await click("#layerDetect");
  await until(
    "document.querySelector('#layerStatus').textContent==='Detection complete'||document.querySelector('#layerStatus').dataset.error==='true'",
    180000,
  );
  assert.equal(
    await evaluate("document.querySelector('#layerStatus').dataset.error"),
    "false",
    await evaluate("document.querySelector('#layerStatus').textContent"),
  );
  assert.equal(await evaluate("GVApp.diagnostics().processing.active"), 0);
  assert.equal(await evaluate("GVApp.diagnostics().directory.loaded"), 3);
  const result = await evaluate(
    "document.querySelector('#layerDetectionResults').textContent",
  );
  const analysis = await evaluate(
    "({size:__layerResult.size,properties:__layerResult.fc.properties,inferred:__layerResult.inference.inferredWindows,leases:GVApp.diagnostics().processing.last.models.leased})",
  );
  assert.ok(analysis.inferred > 0);
  assert.equal(analysis.properties.source, "Uploaded layer");
  assert.deepEqual(
    analysis.size,
    await evaluate("[__layerInput.w,__layerInput.h]"),
  );
  assert.equal(analysis.properties.aoi_id, undefined);
  assert.equal(analysis.leases, 0);
  assert.deepEqual(analysis.properties.bands, [1, 2, 3]);
  if (process.env.GMD_LAYER_MODEL)
    assert.ok(["wasm", "webgpu"].includes(analysis.properties.provider));
  if (!process.env.GMD_LAYER_MODEL) assert.match(result, /1 object/);
  assert.equal(
    await evaluate(
      "getComputedStyle(document.documentElement).getPropertyValue('--rail').trim()",
    ),
    "#16202b",
  );
  assert.equal(
    await evaluate(
      "getComputedStyle(document.querySelector('.app')).gridTemplateColumns.split(' ').slice(0,2).join(' ')",
    ),
    "64px 380px",
  );
  let shot = await page("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(
    path.join(screens, "desktop.png"),
    Buffer.from(shot.data, "base64"),
  );
  await evaluate(
    "document.querySelector('#layerDetect').click();document.querySelector('#layerStop').click()",
  );
  await until(
    "document.querySelector('#layerStatus').textContent.startsWith('Stopped')&&GVApp.diagnostics().processing.active===0",
  );
  await click("#layerClose");
  await press(`(${raster}).querySelector('[data-action=details]')`);
  await until(
    "document.querySelector('#layerDetails')&&!document.querySelector('#layerDetails').hidden&&document.querySelector('#layerRenderBody')&&!document.querySelector('#layerRenderBody').hidden&&!document.querySelector('#layerApply').disabled",
    180000,
  );
  assert.equal(
    await evaluate("document.querySelectorAll('.layer-histogram').length"),
    3,
  );
  await page("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const dimensions = await evaluate(
    "(()=>{const e=document.querySelector('#layerDetails'),r=e.getBoundingClientRect();return{left:r.left,right:r.right,bottom:r.bottom,overflow:e.scrollWidth>e.clientWidth,doc:document.documentElement.scrollWidth};})()",
  );
  assert.ok(
    dimensions.left >= 0 && dimensions.right <= 390 && dimensions.bottom < 844,
  );
  assert.equal(dimensions.overflow, false);
  assert.equal(dimensions.doc, 390);
  shot = await page("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(
    path.join(screens, "mobile.png"),
    Buffer.from(shot.data, "base64"),
  );
  await page("Emulation.clearDeviceMetricsOverride");
  await page("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Escape",
    code: "Escape",
  });
  await until("document.querySelector('#layerDetails').hidden");
  assert.deepEqual(await evaluate("GVLayerDetails.diagnostics()"), {
    created: 5,
    active: 0,
    terminated: 5,
  });
  console.log(
    JSON.stringify({
      layerInspector: true,
      histograms: true,
      stretch: true,
      gamma: true,
      pixelsChanged: true,
      cancelled: true,
      bandSelection: true,
      vectorDetails: true,
      vectorStyle: true,
      nativeDetection: true,
      realModel: Boolean(process.env.GMD_LAYER_MODEL),
      result,
      analysis,
      mobile: dimensions,
      originalProviderPresent: Boolean(original),
    }),
  );
};
