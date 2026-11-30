/* Lazy file ingestion client. Upload bytes go directly to object storage. */
(function (root) {
"use strict";
const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
const bytes = value => value < 1024 ? `${value} B` : value < 1048576 ? `${(value / 1024).toFixed(1)} KiB` : `${(value / 1048576).toFixed(1)} MiB`;
const abortError = () => new DOMException("Upload paused. Reselect the file to resume.", "AbortError");
const glyphs={info:'M12 11v6m0-10v1M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18',file:'M14 3H5v18h14V8zM14 3v5h5',raster:'M4 4h16v16H4zM4 12h16M12 4v16',vector:'m6 6 12 3-8 10zM6 3v6M3 6h6M18 6v6m-3-3h6M10 16v6m-3-3h6',folder:'M3 7V5h6l2 2h10v13H3z',map:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18',download:'M12 3v12m-4-4 4 4 4-4M4 17v4h16v-4',close:'m6 6 12 12M18 6 6 18',trash:'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6m4-6v6',retry:'M20 5v6h-6M4 19v-6h6M5 9a7 7 0 0 1 12-4l3 6M4 13l3 6a7 7 0 0 0 12-4'};
const icon=name=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${glyphs[name]||glyphs.file}"/></svg>`;
const addedAt=value=>{const date=new Date(typeof value==='number'?value*1000:value);return Number.isNaN(date.getTime())?'—':date.toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'});};

function client(base = "", fetcher = fetch) {
  base = base.trim().replace(/\/+$/, "");
  if (base && !/^https?:\/\/[^/]+/i.test(base)) throw new Error("Enter an HTTP or HTTPS server URL");
  return { base, async request(path, { method = "GET", body, signal } = {}) {
    const timeout = AbortSignal.timeout(120000);
    const response = await fetcher(base + path, { method, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      const error = new Error(typeof data.detail === "string" ? data.detail : `File server returned HTTP ${response.status}`);
      error.status = response.status; throw error;
    }
    return response.json();
  } };
}

async function fingerprint(file) {
  // A bounded re-selection fingerprint, not a whole-file integrity checksum.
  const sample = 1024 * 1024;
  const metadata = new TextEncoder().encode(`${file.name}\n${file.size}\n${file.lastModified || 0}\n`);
  const buffer = await new Blob([metadata, file.slice(0, sample), file.slice(Math.max(sample, file.size - sample))]).arrayBuffer();
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", buffer))].map(v => v.toString(16).padStart(2, "0")).join("");
}

function putPart(url, blob, signal, progress = () => {}) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const finish = (error, value) => { signal.removeEventListener("abort", abort); error ? reject(error) : resolve(value); };
    xhr.open("PUT", url); xhr.timeout = 120000;
    xhr.upload.onprogress = event => progress(event.loaded);
    xhr.onerror = () => finish(new Error("Chunk upload failed. Check the object storage URL and CORS settings."));
    xhr.ontimeout = () => finish(new Error("Chunk upload timed out"));
    xhr.onabort = () => finish(abortError());
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) return finish(new Error(`Chunk upload returned HTTP ${xhr.status}`));
      const etag = xhr.getResponseHeader("ETag");
      if (!etag) return finish(new Error("Storage did not expose ETag. Check its CORS configuration."));
      finish(null, etag.replace(/"/g, ""));
    };
    signal.addEventListener("abort", abort, { once: true }); xhr.send(blob);
  });
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const abort = () => { clearTimeout(timer); reject(abortError()); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}

async function uploadFile({ api, file, session, signal, onProgress = () => {}, sendPart = putPart, wait = delay }) {
  const stop = new AbortController(), combined = AbortSignal.any([signal, stop.signal]);
  const path = `/api/uploads/${encodeURIComponent(session.id)}`;
  const count = Math.ceil(file.size / session.part_size);
  const saved = await api.request(path + "/parts", { signal: combined });
  const parts = new Map(), loaded = new Map();
  for (const part of saved.parts) {
    const expected = Math.min(session.part_size, file.size - (part.part_number - 1) * session.part_size);
    if (part.part_number >= 1 && part.part_number <= count && part.size === expected) {
      parts.set(part.part_number, { part_number: part.part_number, etag: part.etag });
      loaded.set(part.part_number, part.size);
    }
  }
  const update = () => onProgress(Math.min(file.size, [...loaded.values()].reduce((a, b) => a + b, 0)), file.size);
  update();
  let next = 1, failure;
  const worker = async () => {
    while (next <= count) {
      if (combined.aborted) throw abortError();
      const number = next++;
      if (parts.has(number)) continue;
      const offset = (number - 1) * session.part_size, blob = file.slice(offset, offset + session.part_size);
      for (let attempt = 0; ; attempt++) {
        try {
          // Refresh the signature on every retry, including an expired URL.
          const signed = await api.request(path + `/parts/${number}`, { method: "POST", signal: combined });
          const etag = await sendPart(signed.url, blob, combined, value => { loaded.set(number, value); update(); });
          parts.set(number, { part_number: number, etag }); loaded.set(number, blob.size); update(); break;
        } catch (error) {
          loaded.set(number, 0); update();
          if (combined.aborted || attempt >= 2) throw error;
          await wait(500 * 2 ** attempt, combined);
        }
      }
    }
  };
  await Promise.allSettled(Array.from({ length: Math.min(3, count) }, async () => {
    try { await worker(); } catch (error) { if (!failure) failure = error; stop.abort(); }
  }));
  if (failure) throw failure;
  if (signal.aborted) throw abortError();
  if (parts.size !== count) throw new Error("Some upload parts are missing");
  return api.request(path + "/complete", { method: "POST", signal,
    body: { parts: [...parts.values()].sort((a, b) => a.part_number - b.part_number) } });
}

// Session payload ownership; Cesium owns its own render objects and URLs.
function createLayerStore({ map, L, changed = () => {} }) {
  const entries = new Map();
  const layerId = (row, file) => `${row.id}:${row.attempt}:${file.id}`;
  const layers = () => [...entries.values()].filter(entry => entry.ready);
  function remove(id) {
    const entry = entries.get(id); if (!entry) return;
    entry.owner.abort();
    if (entry.leaflet) map.removeLayer(entry.leaflet);
    if (entry.url) URL.revokeObjectURL(entry.url);
    entries.delete(id); changed();
  }
  function update2D(entry) {
    if (entry.kind === 'raster') entry.leaflet?.setOpacity(entry.opacity);
    else entry.leaflet?.setStyle({ color:entry.color, opacity: entry.opacity, fillOpacity: entry.opacity * .3 });
    if (entry.leaflet) {
      if (entry.visible && !map.hasLayer(entry.leaflet)) entry.leaflet.addTo(map);
      if (!entry.visible && map.hasLayer(entry.leaflet)) map.removeLayer(entry.leaflet);
    }
  }
  async function add(row, file, load) {
    const id = layerId(row, file);
    if (entries.has(id)) return entries.get(id).pending;
    if (entries.size >= 8) throw new Error('Remove a map layer before adding another (maximum 8).');
    const entry = { id, uploadId: row.id, fileId: file.id, attempt: row.attempt, name: file.name,
      row, file, kind: file.kind, bounds: file.bbox, visible: true, opacity: .9, color: '#20b5cd', owner: new AbortController() };
    entries.set(id, entry); changed();
    entry.pending = (async () => {
      try {
        Object.assign(entry, await load(entry.owner.signal));
        if (entries.get(id) !== entry || entry.owner.signal.aborted) throw abortError();
        let features = 0, vertices = 0, pixels = 0;
        for (const item of entries.values()) {
          if (item.fc) {
            features += item.fc.features.length;
            const visit = value => { if (typeof value[0] === 'number') vertices++; else value.forEach(visit); };
            const geometry = g => { if (g.type === 'GeometryCollection') g.geometries.forEach(geometry); else visit(g.coordinates); };
            item.fc.features.forEach(f => geometry(f.geometry));
          }
          if (item.image) pixels += item.image.size[0] * item.image.size[1];
        }
        if (features > 10000 || vertices > 200000 || pixels * 4 > 64 * 1048576) throw new Error('Selected layers exceed the display budget (10,000 features / 200,000 vertices / 64 MiB raster pixels). Download large layers or remove another layer.');
        if (entry.fc) entry.leaflet = L.geoJSON(entry.fc, { style: { color: entry.color, weight: 2, opacity: entry.opacity, fillOpacity: entry.opacity * .3 },
          pointToLayer: (_feature, point) => L.circleMarker(point, { radius: 5, color: entry.color, opacity: entry.opacity }) });
        else {
          entry.url = URL.createObjectURL(entry.image.blob);
          const [w,s,e,n] = entry.bounds;
          entry.leaflet = L.imageOverlay(entry.url, [[s,w],[n,e]], { opacity: entry.opacity, interactive: false });
        }
        entry.ready = true; update2D(entry); changed(); return entry;
      } catch (error) { if (entries.get(id) === entry) remove(id); throw error; }
    })();
    return entry.pending;
  }
  return { entries, layers, layerId, add, remove,
    visibility(id, visible) { const entry = entries.get(id); if (entry) { entry.visible = visible; update2D(entry); changed(); } },
    render(id,blob,size,renderState,bounds) { const entry=entries.get(id);if(!entry?.image)return;const pixels=size[0]*size[1]+[...entries.values()].filter(item=>item!==entry&&item.image).reduce((sum,item)=>sum+item.image.size[0]*item.image.size[1],0);if(!Number.isSafeInteger(pixels)||pixels*4>64*1048576)throw Error('Rendered layers exceed the 64 MiB display budget. Remove another raster layer.');const previous=entry.url;entry.image={...entry.image,blob,size,bounds:bounds||entry.bounds};if(bounds){entry.bounds=bounds;const [w,s,e,n]=bounds;entry.leaflet?.setBounds([[s,w],[n,e]]);}entry.renderState=renderState;entry.url=URL.createObjectURL(blob);entry.leaflet?.setUrl(entry.url);if(previous)URL.revokeObjectURL(previous);changed(); },
    color(id,value) {const entry=entries.get(id);if(entry){entry.color=value;update2D(entry);changed();}},
    opacity(id, value) { const entry = entries.get(id); if (entry) { entry.opacity = Math.max(0, Math.min(1, value)); update2D(entry); changed(); } },
    clear() { for (const id of entries.keys()) remove(id); },
    diagnostics() { return { loaded: layers().length, pending: entries.size - layers().length,
      visible: layers().filter(entry => entry.visible).length, urls: layers().filter(entry => entry.url).length }; }
  };
}

function create({ root: panel, apiBase = '', api: suppliedApi, saveFile, map, L, showLayer, models = () => [], runDetection, changed = () => {} }) {
  const $ = selector => panel.querySelector(selector);
  const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
  const save = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} };
  // Integrated deployments use the same-origin API; static deployments receive
  // a published API base without asking users for server addresses.
  const api = suppliedApi || client(apiBase), local = api.mode === 'browser', shared = api.mode === 'seaweedfs', managed = local || shared;
  let visible = false, generation = 0, timer = null, catalogOwner = null, uploadOwner = null, connectionOwner = null;
  let offset = 0, ready = false, selected = null, folders = [], rows = [], queryTimer = null;
  let inspectedId = null, inspector = null;
  const folderKey='gv_directoryFolder:'+api.base;
  let folder = read(folderKey,local?'root':read('gv_directoryFolder','root')), restored = false;
  const status = (message,tone='info') => { $('#filesStatus').textContent = message;$('#filesStatus').dataset.tone=tone; };
  const uploadStatus = message => { $('#uploadStatus').textContent = message; };
  const selectedKey = 'gv_directoryLayers:' + api.base;
  const store = createLayerStore({ map, L, changed() {
    save(selectedKey, store.layers().filter(entry=>!entry.derived).map(entry => ({ uploadId: entry.uploadId, fileId: entry.fileId, attempt: entry.attempt,
      visible: entry.visible, opacity: entry.opacity })));
    renderActive(); renderRows(); changed();
  } });
  const busy = value => { $('#uploadPause').hidden = !value;$('#uploadProgress').hidden=!value; $('#uploadStart').disabled = value || !selected || !ready;
    $('#uploadFile').disabled = value; $('#directoryNew').disabled = value || !ready; };
  const parent = id => folders.find(item => item.id === id);
  function directoryPath(id) {
    const names = [], seen = new Set();
    while (id && id !== 'root' && !seen.has(id)) { seen.add(id); const item = parent(id); if (!item) break; names.unshift(item.name); id = item.parent_id; }
    return '/' + names.join('/');
  }
  function openDirectory(id) {
    folder = id || 'root'; offset = 0; save(folderKey, folder);
    generation++; catalogOwner?.abort(); catalogOwner = null; refresh();
  }
  function renderDirectories() {
    const chain = []; let id = folder, seen = new Set();
    while (id !== 'root' && !seen.has(id)) { seen.add(id); const item = parent(id); if (!item) break; chain.unshift(item); id = item.parent_id || 'root'; }
    $('#directoryPath').innerHTML = '<button type="button" class="btn ghost" data-directory="root">All files</button>' + chain.map(item => `<span aria-hidden="true">/</span><button type="button" class="btn ghost" data-directory="${esc(item.id)}">${esc(item.name)}</button>`).join('');
    $('#directoryChildren').innerHTML = folders.filter(item => (item.parent_id || 'root') === folder).map(item => `<button type="button" class="directory-folder" data-directory="${esc(item.id)}" title="${esc(item.name)}">${icon('folder')} ${esc(item.name)}</button>`).join('');
    panel.querySelectorAll('[data-directory]').forEach(button => button.onclick = () => openDirectory(button.dataset.directory));
    $('#uploadDirectory').textContent = (local?'Add files to ':'Upload into ') + directoryPath(folder);
  }
  function renderActive() {
    const focusRow=document.activeElement?.closest?.('[data-layer]'),focusControl=focusRow&&['visible','zoom','details','remove','opacity'].find(key=>document.activeElement.hasAttribute('data-'+key));
    const focusLayer=focusRow?.dataset.layer;
    $('#directoryLayerCount').textContent = store.layers().filter(entry => entry.visible).length;
    $('#filesLayerSection').hidden = !store.entries.size;
    $('#directoryActive').innerHTML = [...store.entries.values()].map(entry => `<div class="directory-layer" data-layer="${esc(entry.id)}">
      <label class="row"><input type="checkbox" data-visible aria-label="Show ${esc(entry.name)}" ${entry.visible ? 'checked' : ''} ${entry.ready ? '' : 'disabled'}><span title="${esc(entry.name)}">${esc(entry.name)}</span></label>
      <button type="button" class="icon-btn" data-details title="Layer details" aria-label="Details for ${esc(entry.name)}" ${entry.ready ? '' : 'disabled'}>${icon('info')}</button><button type="button" class="icon-btn" data-zoom title="Zoom to layer" aria-label="Zoom to ${esc(entry.name)}" ${entry.ready ? '' : 'disabled'}>${icon('map')}</button><button type="button" class="icon-btn" data-remove title="Remove layer" aria-label="Remove ${esc(entry.name)}">${icon('close')}</button>
      <label class="layer-opacity"><input type="range" data-opacity min="0" max="100" value="${Math.round(entry.opacity*100)}" aria-label="Opacity for ${esc(entry.name)}"></label></div>`).join('');
    $('#directoryActive').querySelectorAll('[data-layer]').forEach(element => {
      const id = element.dataset.layer;
      element.querySelector('[data-visible]').onchange = event => store.visibility(id, event.target.checked);
      element.querySelector('[data-opacity]').onchange = event => store.opacity(id, Number(event.target.value)/100);
      element.querySelector('[data-remove]').onclick = () => {if(inspector?.isOpen(id))inspector.close();store.remove(id);};
      element.querySelector('[data-details]').onclick=event=>inspect(store.entries.get(id).row,store.entries.get(id).file,event.currentTarget).catch(error=>status(error.message,'error'));
      element.querySelector('[data-zoom]').onclick = () => showLayer(store.entries.get(id).bounds).catch(error => status(error.message,'error'));
    });
    if(focusControl)[...$('#directoryActive').querySelectorAll('[data-layer]')].find(e=>e.dataset.layer===focusLayer)?.querySelector('[data-'+focusControl+']')?.focus({preventScroll:true});
  }
  function renderRows() {
    const focused=document.activeElement?.closest?.('[data-upload]'),focusKey=focused&&{upload:focused.dataset.upload,file:document.activeElement.closest('[data-file]')?.dataset.file,action:document.activeElement.dataset.action,summary:document.activeElement.tagName==='SUMMARY',move:document.activeElement.hasAttribute('data-move'),toggle:document.activeElement.hasAttribute('data-toggle')};
    $('#fileCount').textContent=rows.length;
    $('#uploadedFiles').innerHTML = rows.map(row => {const primary=row.processed_files.find(f=>f.bbox),kind=primary?.kind||row.processed_files[0]?.kind||'file',state=({completed:'Ready',stored:'Original only',failed:'Failed',uploading:'Uploading',processing:'Processing',queued:'Queued'})[row.status]||row.status;
      return `<details class="uploaded-file" data-upload="${esc(row.id)}" data-state="${esc(row.status)}" ${inspectedId===row.id?'open':''}>
      <summary aria-label="Details for ${esc(row.name)}"><span class="file-icon">${icon(kind)}</span><span class="file-caption"><strong title="${esc(row.name)}">${esc(row.name)}</strong><span class="file-meta"><span>${bytes(row.size)}</span><span aria-hidden="true">·</span><span class="file-state">${esc(state)}</span></span></span>${primary?`<span class="file-quick-map" data-file="${esc(primary.id)}"><button type="button" class="icon-btn" data-action="globe" title="View on map" aria-label="View ${esc(row.name)} on map">${icon('map')}</button></span>`:''}</summary>
      <div class="file-details">
      ${row.name.length>24?`<p class="file-fullname">${esc(row.name)}</p>`:''}
      <dl class="file-facts"><div><dt>Format</dt><dd>${esc(row.name.split('.').at(-1).toUpperCase())}</dd></div><div><dt>Size</dt><dd>${bytes(row.size)}</dd></div><div><dt>Layers</dt><dd>${row.processed_files.length}</dd></div><div><dt>Added</dt><dd>${esc(addedAt(row.created_at))}</dd></div></dl>
      ${row.error ? `<p class="file-error" role="status">${esc(row.error)}</p>` : ''}
      ${row.status === 'uploading' ? '<p class="hint">Reselect the original to resume.</p><button class="btn" data-action="cancel">Cancel</button>' : ''}
      <div class="file-actions">${row.status === 'failed' ? `<button class="btn" data-action="retry" title="Retry processing">${icon('retry')}Retry</button>` : ''}
      ${['completed','stored','failed','queued','processing'].includes(row.status)?`<button class="btn" data-action="source" title="Download original">${icon('download')}Original</button>`:''}
      ${managed&&row.status!=='processing'?`<button class="icon-btn danger" data-action="remove-file" title="${shared?'Delete shared file':'Delete saved copy'}" aria-label="Delete ${esc(row.name)}">${icon('trash')}</button>`:''}</div>
      ${row.processed_files.map(file => {
        const entry = store.entries.get(store.layerId(row,file)), spatial = file.bbox;
        return `<div class="directory-result" data-file="${esc(file.id)}"><div class="row">${spatial ? `<input type="checkbox" data-toggle ${entry ? 'checked' : ''} aria-label="Show ${esc(file.name)} on globe">` : ''}<span class="layer-name" title="${esc(file.name)}">${esc(file.name)}</span><span class="pill">${esc(file.kind)}</span></div>
        <div class="row"><button type="button" class="icon-btn" data-action="details" title="Layer details" aria-label="Details for ${esc(file.name)}">${icon('info')}</button>${spatial ? `<button type="button" class="btn" data-action="globe">${icon('map')}Zoom to layer</button>` : '<span class="hint">No map location</span>'}<button type="button" class="btn" data-action="download" title="Download processed file">${icon('download')}Output</button></div>
        ${file.message?`<details class="help-note"><summary>Format notes</summary><p class="hint">${esc(file.message)}</p></details>`:''}
        ${spatial?`<details class="help-note"><summary>Extent · WGS 84</summary><div class="extent-grid">${spatial.map((v,i)=>`<span>${['West','South','East','North'][i]} ${Number(v).toFixed(5)}</span>`).join('')}</div></details>`:''}</div>`;
      }).join('')}
      <label class="hint">Folder<select data-move aria-label="Directory for ${esc(row.name)}"><option value="root">/</option>${folders.map(item => `<option value="${esc(item.id)}">${esc(directoryPath(item.id).length>96?'…'+directoryPath(item.id).slice(-93):directoryPath(item.id))}</option>`).join('')}</select></label>
      </div></details>`;}).join('') || `<div class="empty-state">${icon('folder')}<b>No files yet</b><span>Add a file to this folder.</span></div>`;
    $('#uploadedFiles').querySelectorAll('[data-upload]').forEach(element => {
      const row = rows.find(item => item.id === element.dataset.upload);
      element.querySelector('summary').onclick=event=>{if(event.target.closest('button'))return;inspectedId=element.open?null:row.id;if(!element.open)$('#uploadedFiles').querySelectorAll('[data-upload]').forEach(other=>{if(other!==element)other.open=false;});};
      element.ontoggle=()=>{if(element.open){if(inspectedId===row.id)return;inspectedId=row.id;$('#uploadedFiles').querySelectorAll('[data-upload]').forEach(other=>{if(other!==element)other.open=false;});}else if(inspectedId===row.id)inspectedId=null;};
      const move = element.querySelector('[data-move]'); move.value = row.folder_id || 'root';
      move.onchange = async () => { try { await api.request(`/api/uploads/${row.id}/directory`, { method:'PATCH',body:{folder_id:move.value==='root'?null:move.value} }); await refresh(); } catch(error) { status(error.message,'error'); } };
      element.querySelectorAll('[data-toggle]').forEach(input => input.onchange = async () => {
        const file = row.processed_files.find(f => f.id === input.closest('[data-file]').dataset.file);
        if (!input.checked) return store.remove(store.layerId(row,file));
        try { await enable(row,file,true); } catch(error) { if(error.name!=='AbortError') status(error.message,'error'); }
      });
      element.querySelectorAll('[data-action]').forEach(button => button.onclick = async event => {
        event?.preventDefault();event?.stopPropagation();
        const file = row.processed_files.find(f => f.id === button.closest('[data-file]')?.dataset.file);
        button.disabled = true;
        try { await action(button.dataset.action,row,file,button); } catch(error) { if(error.name!=='AbortError') status(error.message,'error'); }
        finally { button.disabled = false; }
      });
    });
    if(focusKey){
      const element=[...$('#uploadedFiles').querySelectorAll('[data-upload]')].find(e=>e.dataset.upload===focusKey.upload);
      const target=focusKey.summary?element?.querySelector('summary'):focusKey.move?element?.querySelector('[data-move]'):
        focusKey.toggle?[...element?.querySelectorAll('[data-toggle]')||[]].find(e=>e.closest('[data-file]').dataset.file===focusKey.file):
        [...element?.querySelectorAll('[data-action]')||[]].find(e=>e.dataset.action===focusKey.action&&e.closest('[data-file]')?.dataset.file===focusKey.file);
      target?.focus({preventScroll:true});
    }
  }
  async function readArtifact(row,file,role,signal) {
    if(managed)return api.readArtifact(row,file,role,signal);
    const signed=await api.request(`/api/uploads/${row.id}/files/${file.id}/${role}`,{signal});
    const response=await fetch(signed.url,{signal});if(!response.ok)throw Error(`Layer download returned HTTP ${response.status}`);return response.blob();
  }
  async function payload(row,file,signal) {
    if (!['vector','raster'].includes(file.kind)) {
      const [w,s,e,n]=file.bbox;
      return {fc:{type:'FeatureCollection',features:[{type:'Feature',properties:{name:file.name},geometry:{type:'Point',coordinates:[(w+e)/2,(s+n)/2]}}]}};
    }
    const role = file.kind === 'vector' ? 'data' : 'preview', artifact = file.artifacts.find(a => a.role===role);
    if (!artifact || artifact.size > 20*1048576 || file.feature_count > 10000) throw new Error('Layer exceeds the globe display limit (20 MiB / 10,000 features). Download it or select a smaller layer.');
    const blob=await readArtifact(row,file,role,signal);
    if(file.kind==='vector') return {fc:JSON.parse(await blob.text())};
    const bitmap = await createImageBitmap(blob);
    const size = [bitmap.width,bitmap.height]; bitmap.close();
    return {image:{blob,size,bounds:file.bbox}};
  }
  async function enable(row,file,zoom) {
    const entry = await store.add(row,file,signal => payload(row,file,signal));
    if (zoom && store.entries.has(entry.id)) await showLayer(entry.bounds);
    return entry;
  }
  async function inspect(row,file,trigger) {
    await root.GVEngine.ensureLibrary('layerDetails');
    if(!inspector)inspector=root.GVLayerDetails.create({models,runDetection});
    const entry=store.entries.get(store.layerId(row,file))||(file.bbox?await enable(row,file,false):{id:store.layerId(row,file),color:'#20b5cd'});
    await inspector.open({row,file,entry,readArtifact:(role,signal)=>readArtifact(row,file,role,signal),
      zoom:()=>showLayer(entry.bounds),download:()=>entry.derived?saveFile(file.name+'.geojson',new Blob([JSON.stringify(entry.fc)],{type:'application/geo+json'})):action('download',row,file),
      render:(blob,size,state,bounds)=>store.render(entry.id,blob,size,state,bounds),color:value=>{store.color(entry.id,value);},
      checkDetection(){if(store.entries.size>=8&&![...store.entries.values()].some(e=>e.derivedFrom===entry.id))throw Error('Remove a map layer before running detection (maximum 8 including results).');},
      async detected(result){
        if(!store.entries.has(entry.id))throw Error('The source layer was removed.');
        for(const item of store.entries.values())if(item.derivedFrom===entry.id)store.remove(item.id);
        const detectionFile={id:file.id+':detections:'+crypto.randomUUID(),name:file.name+' · detections',kind:'vector',bbox:result.bounds,artifacts:[]};
        const detection=await store.add(row,detectionFile,async()=>({fc:result.fc,derived:true,derivedFrom:entry.id}));
        detection.color='#f2a516';store.color(detection.id,detection.color);
      },saveResult:result=>saveFile(file.name.replace(/\.[^.]+$/,'')+'-detections.geojson',new Blob([JSON.stringify(result.fc)],{type:'application/geo+json'}))},trigger);
  }
  async function action(kind,row,file,trigger) {
    if(kind==='details')return inspect(row,file,trigger);
    if(managed&&kind==='source'){saveFile(row.name,await api.readSource(row.id));return;}
    if(managed&&kind==='download'){const artifact=file.artifacts.find(a=>a.role==='data');const extension=artifact?.media_type==='application/geo+json'?'.geojson':artifact?.media_type==='image/tiff'?'.tif':'';saveFile(file.name+(extension&&!file.name.toLowerCase().endsWith(extension)?extension:''),await api.readArtifact(row,file,'data'));return;}
    if(managed&&kind==='remove-file'){if([...store.entries.values()].some(e=>e.uploadId===row.id&&inspector?.isOpen(e.id)))inspector.close();await api.remove(row.id);for(const entry of store.entries.values())if(entry.uploadId===row.id)store.remove(entry.id);return refresh();}
    if(kind==='source') {const signed=await api.request(`/api/uploads/${row.id}/source`);const link=document.createElement('a');link.href=signed.url;link.target='_blank';link.rel='noopener';link.click();return;}
    if(kind==='globe') return enable(row,file,true);
    if(kind==='retry' || kind==='cancel') {
      await api.request(`/api/uploads/${row.id}${kind==='retry'?'/retry':''}`,{method:kind==='retry'?'POST':'DELETE'}); return refresh();
    }
    const signed=await api.request(`/api/uploads/${row.id}/files/${file.id}/data?download=true`);
    const link=document.createElement('a');link.href=signed.url;link.target='_blank';link.rel='noopener';link.click();
  }
  async function refresh() {
    clearTimeout(timer); if(!visible || !ready || catalogOwner) return;
    const owner=catalogOwner=new AbortController(),epoch=generation;
    try {
      const query=$('#directorySearch').value.trim();
      const [directory,data]=await Promise.all([api.request('/api/directories',{signal:owner.signal}),api.request(`/api/uploads?limit=25&offset=${offset}&folder=${encodeURIComponent(folder)}&q=${encodeURIComponent(query)}`,{signal:owner.signal})]);
      if(owner.signal.aborted || epoch!==generation) return;
      folders=directory.items;rows=data.items;renderDirectories();renderRows();
      $('#filesPrevious').disabled=offset===0;$('#filesNext').disabled=rows.length<25;
      status(shared?'Shared storage':local?'On this device':'Connected');
    } catch(error) { if(!owner.signal.aborted) status(error.message,'error'); }
    finally { if(catalogOwner===owner)catalogOwner=null;if(visible&&epoch===generation)timer=setTimeout(refresh,5000); }
  }
  async function connect() {
    connectionOwner?.abort();const owner=connectionOwner=new AbortController(),epoch=generation;
    ready=false;busy(Boolean(uploadOwner));status('Loading…','busy');
    try {
      const health=await api.request('/api/ingestion/health',{signal:owner.signal});
      if(epoch!==generation || owner.signal.aborted)return;
      const directory=await api.request('/api/directories',{signal:owner.signal});folders=directory.items;
      if(folder!=='root'&&!folders.some(item=>item.id===folder))folder='root';
      renderDirectories();
      ready=health.ok;$('#uploadFile').accept=health.extensions.join(',');
      $('#uploadFormats').textContent=`Accepted file types: ${health.extensions.join(', ')}. ${local?'Browser limit: 128 MiB per file, 512 MiB saved total. GeoJSON/CSV/CZML and browser GDAL formats become globe layers; formats needing native decoders keep their originals for download.':'Spatial data becomes globe layers; documents and media keep their original location metadata.'}`;
      $('#filesStorageHint').textContent=local?'Files are saved and processed in this browser. Spatial outputs can be displayed together on the globe. Clearing site data removes saved copies.':'Uploads are processed on the server. Spatial outputs can be displayed together on the globe; files without coordinates remain in the directory.';
      if(shared){$('#filesStorageHint').textContent='Originals and processed files are saved in shared SeaweedFS storage. Processing runs in this browser. The directory is available from other devices with access.';$('#uploadFormats').textContent+=' Browser processing limit: 128 MiB per file.';}
      $('#uploadStart').textContent=local?'Add file':'Upload';$('#uploadPause').textContent='Stop';
      await refresh();$('#fileUploadPanel').open=rows.length===0;
      if(!restored) {
        restored=true;const selection=read(selectedKey,[]).slice(0,8);
        for(const saved of selection) {
          if(owner.signal.aborted)break;
          try { const row=await api.request(`/api/uploads/${saved.uploadId}`,{signal:owner.signal}),file=row.processed_files.find(f=>f.id===saved.fileId);
            if(file&&row.attempt===saved.attempt&&file.bbox) { await enable(row,file,false);store.visibility(store.layerId(row,file),saved.visible);store.opacity(store.layerId(row,file),saved.opacity); }
          } catch(error) { if(error.name!=='AbortError')status('A saved layer could not be restored: '+error.message); }
        }
      }
    } catch(error) { if(!owner.signal.aborted)status(error.status===404?'File service unavailable. Try Refresh.':error.message,'error'); }
    finally {if(connectionOwner===owner){connectionOwner=null;busy(Boolean(uploadOwner));}}
  }
  $('#directoryNew').onclick=async()=>{
    const input=$('#directoryName'),name=input.value.trim();if(!name)return;
    try {await api.request('/api/directories',{method:'POST',body:{id:crypto.randomUUID(),parent_id:folder==='root'?null:folder,name}});input.value='';$('#directoryCreate').open=false;await refresh();}
    catch(error){status(error.message,'error');}
  };
  $('#directorySearch').oninput=()=>{clearTimeout(queryTimer);queryTimer=setTimeout(()=>{offset=0;generation++;catalogOwner?.abort();catalogOwner=null;refresh();},250);};
  function choose(file){selected=file||null;$('#filePickerName').textContent=selected?selected.name:'Add a file';if(selected)$('#fileUploadPanel').open=true;busy(Boolean(uploadOwner));uploadStatus(selected?bytes(selected.size):'');}
  $('#uploadFile').onchange=event=>choose(event.target.files[0]);
  $('#fileDrop').ondragover=event=>{event.preventDefault();if(!uploadOwner)$('#fileDrop').classList.add('over');};
  $('#fileDrop').ondragleave=()=>$('#fileDrop').classList.remove('over');
  const acceptDrop=event=>{event.preventDefault();event.stopPropagation();$('#fileDrop').classList.remove('over');if(!uploadOwner)choose(event.dataTransfer?.files[0]);};
  $('#fileDrop').ondrop=$('#fileUploadPanel').ondrop=acceptDrop;
  $('#fileUploadPanel').ondragover=event=>{if(!uploadOwner&&Array.from(event.dataTransfer?.types||[]).includes('Files')){event.preventDefault();$('#fileUploadPanel').open=true;}};
  $('#uploadPause').onclick=()=>uploadOwner?.abort();
  $('#uploadStart').onclick=async()=>{
    if(!selected||uploadOwner||!ready)return;
    const file=selected,owner=uploadOwner=new AbortController(),target=folder;busy(true);
    try {
      if(managed){
        $('#uploadProgress').value=0;
        const row=await api.add(file,{folder_id:target==='root'?null:target,signal:owner.signal,onProgress:(message,value)=>{uploadStatus(message);$('#uploadProgress').value=value;}});
        $('#uploadProgress').value=100;uploadStatus(row.status==='stored'?'Original saved.':'File ready.');selected=null;$('#uploadFile').value='';$('#filePickerName').textContent='Add a file';$('#fileUploadPanel').open=false;openDirectory(row.folder_id||'root');return;
      }
      uploadStatus('Checking file and resumable upload…');const hash=await fingerprint(file);if(owner.signal.aborted)throw abortError();
      const sessions=read('gv_uploadSessions',{}),key=api.base+':'+target+':'+hash;
      let id=sessions[key]||crypto.randomUUID();sessions[key]=id;save('gv_uploadSessions',Object.fromEntries(Object.entries(sessions).slice(-200)));
      const initialize=()=>api.request('/api/uploads',{method:'POST',signal:owner.signal,body:{id,name:file.name,size:file.size,fingerprint:hash,content_type:file.type||'application/octet-stream',folder_id:target==='root'?null:target}});
      let session=await initialize();
      if(['cancelled','expired'].includes(session.status)){id=crypto.randomUUID();sessions[key]=id;save('gv_uploadSessions',sessions);session=await initialize();}
      if(session.status==='uploading')await uploadFile({api,file,session,signal:owner.signal,onProgress:(done,total)=>{
        $('#uploadProgress').value=done/total*100;uploadStatus(`Uploading ${bytes(done)} of ${bytes(total)} (${Math.floor(done/total*100)}%)`);
      }});
      delete sessions[key];save('gv_uploadSessions',sessions);uploadStatus('Processing…');selected=null;$('#uploadFile').value='';$('#filePickerName').textContent='Add a file';$('#fileUploadPanel').open=false;
      openDirectory(session.folder_id||'root');
    } catch(error){uploadStatus(managed?(error.name==='AbortError'?'Processing stopped. Any saved original remains available in this directory.':error.message):error.name==='AbortError'?'Upload paused. Reselect the same file to resume.':error.message+' Reselect the same file to retry.');if(managed)await refresh();}
    finally{if(uploadOwner===owner)uploadOwner=null;busy(false);}
  };
  $('#filesRefresh').onclick=()=>ready?refresh():connect();$('#filesClearMap').onclick=()=>{inspector?.close();store.clear();};
  if(shared){api.onUnauthorized=()=>{$('#filesAccess').hidden=false;ready=false;busy(Boolean(uploadOwner));};$('#filesUnlock').onclick=()=>{api.setToken($('#filesAccessToken').value);$('#filesAccessToken').value='';$('#filesAccess').hidden=true;connect();};}
  $('#filesPrevious').onclick=()=>{offset=Math.max(0,offset-25);refresh();};$('#filesNext').onclick=()=>{offset+=25;refresh();};
  renderDirectories();renderActive();
  return { layers:store.layers, diagnostics:()=>({...store.diagnostics(),mode:api.mode||'remote',processing:api.diagnostics?.().active||0,workers:api.diagnostics?.().workers||null}),
    select(id,index){const entry=store.entries.get(id);if(entry){inspectedId=entry.uploadId;(async()=>{if(!rows.some(r=>r.id===entry.uploadId)){const row=await api.request('/api/uploads/'+entry.uploadId);openDirectory(row.folder_id||'root');}else renderRows();status(entry.fc?.features[index]?.properties?.name||entry.name);})().catch(error=>status(error.message,'error'));}},
    show(){visible=true;ready?refresh():connect();},
    hide(){visible=false;generation++;clearTimeout(timer);clearTimeout(queryTimer);catalogOwner?.abort();catalogOwner=null;connectionOwner?.abort();connectionOwner=null;},
    suspend(){inspector?.close();this.hide();ready=false;uploadOwner?.abort();api.suspend?.();const selection=read(selectedKey,[]);store.clear();save(selectedKey,selection);restored=false;}
  };
}

const exports = { client, fingerprint, uploadFile, createLayerStore, create };
if (typeof module !== 'undefined' && module.exports) module.exports = exports;
else root.GVUploads = exports;
})(typeof window !== 'undefined' ? window : globalThis);
