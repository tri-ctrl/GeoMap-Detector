/* Static Pages project path: real IndexedDB, disposable GIS workers and Cesium. */
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http');
if(!process.argv.includes('--scene'))process.argv.push('--scene');
const {withChrome}=require('./chrome.cjs');
const sharedAPI=process.env.GMD_FILES_STORAGE_API||'',storageOrigin=process.env.GMD_FILES_S3_ORIGIN||'';
const testFolder=process.env.GMD_FILES_TEST_FOLDER||'Browser GIS';
const root=path.resolve(__dirname,'../..'),prefix='/GeoMap-Detector/',apiRequests=[],held=[],codecRequests=[];let holdRuntime=false,blockCodec=false;
const mime=file=>file.endsWith('.js')?'application/javascript':file.endsWith('.wasm')?'application/wasm':file.endsWith('.css')?'text/css':file.endsWith('.png')?'image/png':file.endsWith('.json')?'application/json':file.endsWith('.html')?'text/html':'application/octet-stream';
const server=http.createServer((req,res)=>{
 const url=new URL(req.url,'http://local');if(url.pathname.startsWith('/api/'))apiRequests.push(url.pathname);
 if(!url.pathname.startsWith(prefix)){res.writeHead(404);return res.end();}
 const name=decodeURIComponent(url.pathname.slice(prefix.length))||'index.html';if(name==='ingestion-config.json'){res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify(sharedAPI?{mode:'seaweedfs',api_url:sharedAPI}:{mode:'browser',api_url:''}));}
 if(name==='vendor/ingestion/geotiff.js'){codecRequests.push(name);if(blockCodec){res.writeHead(404);return res.end('test decoder unavailable');}}
 if(holdRuntime&&name.includes('gdal3WebAssembly.')){held.push(res);return;}
 const file=name.startsWith('vendor/Cesium/')?path.resolve(root,'node_modules/cesium/Build/Cesium',name.slice('vendor/Cesium/'.length)):path.resolve(root,'frontend',name);
 if(!file.startsWith(root+'/frontend/')&&!file.startsWith(root+'/node_modules/cesium/Build/Cesium/')){res.writeHead(404);return res.end();}
 if(name==='models/yolo11n-obb.onnx'&&process.env.GMD_LAYER_MODEL){res.writeHead(200,{'Content-Type':'application/octet-stream'});return fs.createReadStream(process.env.GMD_LAYER_MODEL).pipe(res);}
 fs.readFile(file,(error,data)=>{
  if(!error&&name==='engine.js'&&process.argv.includes('--layer-details')&&!process.env.GMD_LAYER_MODEL)data=Buffer.concat([data,Buffer.from(`\nself.ort={Tensor:class{constructor(type,data,dims){this.data=data;this.dims=dims;}dispose(){}}};GVEngine.loadModel=async spec=>({key:spec.key,names:spec.names,imgsz:1024,provider:'fixture',session:{inputNames:['images'],outputNames:['output'],run:async()=>{const data=new Float32Array(20);data.set([8,8,8,8,.9]);return{output:{dims:[1,20,1],data,dispose(){}}};},release:async()=>{}}});`)]);
  if(!error&&name==='engine.js'&&process.env.GMD_LAYER_WASM)data=Buffer.concat([data,Buffer.from("\nObject.defineProperty(navigator,'gpu',{value:undefined});")]);
  res.writeHead(error?404:200,{'Content-Type':mime(file),'Cache-Control':'no-cache'});res.end(error?'missing':data);
 });
});
function geotiff(){
 const b=Buffer.alloc(1024);b.write('II');b.writeUInt16LE(42,2);b.writeUInt32LE(8,4);
 const tags=[[256,4,[2]],[257,4,[2]],[258,3,[8,8,8]],[259,3,[1]],[262,3,[2]],[273,4,[0]],[277,3,[3]],[278,4,[2]],[279,4,[12]],[284,3,[1]],[33550,12,[.01,.01,0]],[33922,12,[0,0,0,55.35,25.26,0]],[34735,3,[1,1,0,3,1024,0,1,2,1025,0,1,1,2048,0,1,4326]]];
 b.writeUInt16LE(tags.length,8);let next=8+2+12*tags.length+4;
 for(let i=0;i<tags.length;i++){const [tag,type,values]=tags[i],off=10+i*12,size=type===3?2:type===4?4:8;b.writeUInt16LE(tag,off);b.writeUInt16LE(type,off+2);b.writeUInt32LE(values.length,off+4);let target=off+8;if(values.length*size>4){next=Math.ceil(next/8)*8;target=next;b.writeUInt32LE(target,off+8);next+=values.length*size;}values.forEach((value,n)=>type===3?b.writeUInt16LE(value,target+n*size):type===4?b.writeUInt32LE(value,target+n*size):b.writeDoubleLE(value,target+n*size));}
 const strip=10+tags.findIndex(t=>t[0]===273)*12+8;b.writeUInt32LE(next,strip);Buffer.from([230,10,20,20,230,10,10,20,230,200,200,30]).copy(b,next);return b.subarray(0,next+12);
}
function shapeZip(){
 const shape=Buffer.alloc(128),index=Buffer.alloc(108);for(const b of [shape,index]){b.writeInt32BE(9994,0);b.writeInt32BE(b.length/2,24);b.writeInt32LE(1000,28);b.writeInt32LE(1,32);b.writeDoubleLE(55.36,36);b.writeDoubleLE(25.25,44);b.writeDoubleLE(55.36,52);b.writeDoubleLE(25.25,60);}shape.writeInt32BE(1,100);shape.writeInt32BE(10,104);shape.writeInt32LE(1,108);shape.writeDoubleLE(55.36,112);shape.writeDoubleLE(25.25,120);index.writeInt32BE(50,100);index.writeInt32BE(10,104);
 const dbf=Buffer.alloc(77);dbf[0]=3;dbf.writeUInt32LE(1,4);dbf.writeUInt16LE(65,8);dbf.writeUInt16LE(11,10);dbf.write('name',32);dbf[43]=67;dbf[48]=10;dbf[64]=13;dbf.write(' DXB       ',65);dbf[76]=26;
 const wkt='GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433],AUTHORITY["EPSG","4326"]]';
 return require('fflate').zipSync({'folder/points.shp':shape,'folder/points.shx':index,'folder/points.dbf':dbf,'folder/points.prj':Buffer.from(wkt)});
}
(async()=>{
 await new Promise(resolve=>server.listen(sharedAPI?8127:0,'127.0.0.1',resolve));
 try{await withChrome(async({page,evaluate,until,on,errors})=>{
  const origin='http://127.0.0.1:'+server.address().port,url=origin+prefix,requests=[],fixtures=[];let failArtifactPuts=false;
  const fulfill=(id,body,type)=>page('Fetch.fulfillRequest',{requestId:id,responseCode:200,responseHeaders:[{name:'Content-Type',value:type},{name:'Access-Control-Allow-Origin',value:'*'}],body:Buffer.from(body).toString('base64')});
  on('Fetch.requestPaused',event=>{(async()=>{const address=event.request.url;
   if(failArtifactPuts&&event.request.method==='PUT'&&address.startsWith(storageOrigin+'/')&&/\/staging\/[^/]+\/\d+\//.test(address))return page('Fetch.fulfillRequest',{requestId:event.requestId,responseCode:403,responseHeaders:[{name:'Access-Control-Allow-Origin',value:origin}],body:''});
   if(address.startsWith(origin)||address.startsWith('blob:'+origin)||(sharedAPI&&address.startsWith(sharedAPI+'/'))||(storageOrigin&&address.startsWith(storageOrigin+'/')))return page('Fetch.continueRequest',{requestId:event.requestId});
   if(address.includes('waybackconfig.json'))return fulfill(event.requestId,JSON.stringify({101:{itemTitle:'World Imagery (Wayback 2026-10-29)'}}),'application/json');
   if(process.env.GMD_LAYER_MODEL&&address.includes('/onnxruntime-web@1.20.1/'))return page('Fetch.continueRequest',{requestId:event.requestId});
   const match=address.match(/leaflet@1\.9\.4\/dist\/(leaflet\.(?:js|css))$/);if(match)return fulfill(event.requestId,fs.readFileSync(require.resolve('leaflet/dist/'+match[1])),mime(match[1]));
   if(address.includes('/cesium@1.147.0/Build/Cesium/')){const name=address.split('/Build/Cesium/')[1];return fulfill(event.requestId,fs.readFileSync(path.join(root,'node_modules/cesium/Build/Cesium',name)),mime(name));}
   if(event.resourceType==='Image'||address.includes('/MapServer/tile/'))return fulfill(event.requestId,Buffer.from('R0lGODlhAQABAP///wAAACwAAAAAAQABAAACAkQBADs=','base64'),'image/gif');
   if(event.resourceType==='Stylesheet')return fulfill(event.requestId,'','text/css');
   throw Error('Unexpected fixture request '+address);
  })().catch(error=>{
   // Camera flights, layer deletion and reload cancel in-flight fixture requests.
   if(error.message.includes('"message":"Invalid InterceptionId."'))return;
   fixtures.push(error.message);page('Fetch.failRequest',{requestId:event.requestId,errorReason:'Failed'}).catch(()=>{});
  });});
  on('Network.requestWillBeSent',event=>requests.push(event.request.url));
  await page('Fetch.enable',{patterns:[{urlPattern:'*'}]});
  await page('Page.addScriptToEvaluateOnNewDocument',{source:`Object.defineProperty(window,'CESIUM_BASE_URL',{configurable:true,get:()=>${JSON.stringify(url+'vendor/Cesium/')},set:()=>{}});`});
  await page('Page.navigate',{url});await until('window.GVApp&&GVEngine.diagnostics().startup.appReady!=null');
  await evaluate(`(()=>{const ensure=GVEngine.ensureLibrary;GVEngine.ensureLibrary=async(name,...args)=>{
   await ensure(name,...args);if(name==='cesium'&&!window.__fileViewerWrapped){window.__fileViewerWrapped=true;const Native=Cesium,Viewer=new Proxy(Native.Viewer,{construct(Target,args){return window.__fileViewer=new Target(...args);}});window.Cesium=new Proxy(Native,{get:(target,key)=>key==='Viewer'?Viewer:Reflect.get(target,key)});}
  };})()`);
  const initialRequests=requests.length;assert.equal(requests.some(v=>v.includes('gdal3')),false);
  await evaluate("document.querySelector('[data-tab=files]').click()");
  if(sharedAPI){await until("!document.querySelector('#filesAccess').hidden");await evaluate(`document.querySelector('#filesAccessToken').value=${JSON.stringify(process.env.GMD_FILES_ACCESS_TOKEN)};document.querySelector('#filesUnlock').click()`);}
  const storageStatus=sharedAPI?'Shared storage':'On this device';
  await until(`document.querySelector('#filesStatus').textContent.startsWith(${JSON.stringify(storageStatus)})`);
  assert.equal(await evaluate('document.querySelector("#uploadStart").textContent'),sharedAPI?'Upload':'Add file');
  const aoiCount=await evaluate('document.querySelector("#aoiList").children.length');
  await evaluate(`document.querySelector('#directoryName').value=${JSON.stringify(testFolder)};document.querySelector('#directoryNew').click()`);await until(`Array.from(document.querySelectorAll('#directoryChildren button')).some(b=>b.textContent.includes(${JSON.stringify(testFolder)}))`);
  await evaluate(`Array.from(document.querySelectorAll('#directoryChildren button')).find(b=>b.textContent.includes(${JSON.stringify(testFolder)})).click()`);
  const row=name=>`Array.from(document.querySelectorAll('[data-upload]')).find(r=>r.querySelector('strong')?.textContent===${JSON.stringify(name)})`;
  async function press(expression){const point=await evaluate(`(()=>{const e=${expression};e.scrollIntoView({block:'nearest'});if(!e.checkVisibility())throw Error('Action is hidden');const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);await page('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});await page('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});}
  async function select(name,bytes,type='application/octet-stream'){
   await evaluate(`(()=>{const data=new DataTransfer(),input=document.querySelector('#uploadFile');data.items.add(new File([Uint8Array.from(atob(${JSON.stringify(Buffer.from(bytes).toString('base64'))}),c=>c.charCodeAt(0))],${JSON.stringify(name)},{type:${JSON.stringify(type)}}));input.files=data.files;
    if(${JSON.stringify(name)}==='browser-vector.geojson'){const panel=document.querySelector('#fileUploadPanel');panel.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:data}));const drop=new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:data});panel.dispatchEvent(drop);if(!drop.defaultPrevented)throw Error('File drop must prevent navigation');}else input.dispatchEvent(new Event('change'));
    document.querySelector('#uploadStart').click()})()`);
  }
  async function add(name,bytes,type){await select(name,bytes,type);await until(`Boolean((${row(name)})?.querySelector('[data-action=download], [data-action=retry]'))`,180000);assert.equal(await evaluate(`Boolean((${row(name)}).querySelector('[data-action=download]'))`),true,await evaluate(`(${row(name)}).textContent`));return row(name);}
  const fc={type:'FeatureCollection',features:[{type:'Feature',properties:{name:'Point'},geometry:{type:'Point',coordinates:[55.36,25.25]}},{type:'Feature',properties:{name:'Line'},geometry:{type:'LineString',coordinates:[[55.35,25.24],[55.37,25.26]]}},{type:'Feature',properties:{name:'Polygon'},geometry:{type:'Polygon',coordinates:[[[55.35,25.24],[55.37,25.24],[55.37,25.26],[55.35,25.24]]]}}]};
  const vector=await add('browser-vector.geojson',JSON.stringify(fc),'application/geo+json');assert.equal(requests.some(v=>v.includes('gdal3')),false);
  assert.equal(await evaluate("document.querySelector('.rail [data-tab]').dataset.tab"),'files');
  await press(`(${vector}).querySelector('summary')`);await until(`(${vector}).open`);assert.equal(await evaluate(`(${vector}).querySelector('.file-facts').checkVisibility()`),true);
  await evaluate(`(${vector}).querySelector('summary').focus()`);await page('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r',unmodifiedText:'\r'});await page('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});await until(`!(${vector}).open`,5000);
  await press(`(${vector}).querySelector('[data-action=globe]')`);await until("GVApp.diagnostics().mapDisplay.mode==='3d'&&GVApp.diagnostics().mapDisplay.scene.fileEntities===3",60000);assert.equal(await evaluate(`(${vector}).open`),false);
  await press(`(${vector}).querySelector('summary')`);await until(`(${vector}).open`);
  await evaluate(`window.__fileSummary=(${vector}).querySelector('summary');__fileSummary.focus();document.querySelector('#filesRefresh').click()`);await until(`__fileSummary!==(${vector}).querySelector('summary')`);
  assert.equal(await evaluate(`(${vector}).open&&document.activeElement===(${vector}).querySelector('summary')`),true,'Catalog refresh preserves the selected file and keyboard focus');
  const zipped=await add('browser-shape.zip',shapeZip());await evaluate(`(${zipped}).querySelector('[data-toggle]').click()`);await until('GVApp.diagnostics().mapDisplay.scene.fileEntities===4');await evaluate(`(${zipped}).querySelector('[data-action=remove-file]').click()`);await until('GVApp.diagnostics().mapDisplay.scene.fileEntities===3');
  const unsafe=require('fflate').zipSync({'../escape.geojson':Buffer.from(JSON.stringify(fc))});await select('unsafe.zip',unsafe);await until(`Boolean((${row('unsafe.zip')})?.querySelector('[data-action=retry]'))`);assert.match(await evaluate(`(${row('unsafe.zip')}).textContent`),/unsafe file path/);await evaluate(`(${row('unsafe.zip')}).querySelector('[data-action=remove-file]').click()`);await until(`!(${row('unsafe.zip')})`);
  holdRuntime=true;await select('browser-raster.tif',geotiff(),'image/tiff');await until("document.querySelector('#uploadStatus').textContent.includes('Loading GIS tools')");await evaluate("document.querySelector('#uploadPause').click()");
  await until(`Boolean((${row('browser-raster.tif')})?.querySelector('[data-action=retry]'))`);holdRuntime=false;for(const response of held.splice(0))response.destroy();
  await evaluate(`(${row('browser-raster.tif')}).querySelector('[data-action=retry]').click()`);await until(`Boolean((${row('browser-raster.tif')})?.querySelector('[data-action=download]'))`,180000);
  await evaluate(`(${row('browser-raster.tif')}).querySelector('[data-toggle]').click()`);await until('GVApp.diagnostics().mapDisplay.scene.fileRasters===1&&GVApp.diagnostics().mapDisplay.scene.fileVectors===1');
  assert.equal(await evaluate('GVApp.diagnostics().mapDisplay.scene.fileEntities'),3);
  const layerCount=await evaluate('GVApp.diagnostics().directory.loaded');assert.equal(layerCount,2);
  await evaluate("document.querySelector('#filesClearMap').click()");await until('GVApp.diagnostics().mapDisplay.scene.fileLayers===0');
  const record=await evaluate("GVApp.diagnostics().mapDisplay.scene");assert.equal(record.urlsCreated,record.urlsRevoked);
  await add('requires-native.ecw','original ECW bytes');assert.equal(await evaluate(`Boolean((${row('requires-native.ecw')}).querySelector('[data-toggle]'))`),false);assert.match(await evaluate(`(${row('requires-native.ecw')}).textContent`),/native decoder/);
  await select('invalid.csv','lat,lon\n999,55\n','text/csv');await until(`Boolean((${row('invalid.csv')})?.querySelector('[data-action=retry]'))`);assert.match(await evaluate(`(${row('invalid.csv')}).textContent`),/longitude/);
  if(sharedAPI){
   failArtifactPuts=true;await select('failed-output.geojson',JSON.stringify(fc),'application/geo+json');await until(`Boolean((${row('failed-output.geojson')})?.querySelector('[data-action=retry]'))`);
   assert.match(await evaluate(`(${row('failed-output.geojson')}).textContent`),/403/);assert.equal(await evaluate('GVApp.diagnostics().directory.processing'),0);
   failArtifactPuts=false;await evaluate(`(${row('failed-output.geojson')}).querySelector('[data-action=retry]').click()`);await until(`Boolean((${row('failed-output.geojson')})?.querySelector('[data-action=download]'))`,180000);
   await evaluate(`(${row('failed-output.geojson')}).querySelector('[data-action=remove-file]').click()`);await until(`!(${row('failed-output.geojson')})`);
  }
  assert.equal(codecRequests.length,0,'JPEG decoder must remain lazy for other formats');
  if(process.argv.includes('--layer-details')){
   const gray=await add('uint16-nodata.tif',fs.readFileSync(path.join(root,'tests/fixtures/layer-render/uint16-nodata.tif')),'image/tiff');
   await press(`(${gray}).querySelector('summary')`);await press(`(${gray}).querySelector('[data-action=details]')`);
   await until("document.querySelector('#layerDetails')&&!document.querySelector('#layerDetails').hidden&&document.querySelector('#layerRenderBody')&&!document.querySelector('#layerRenderBody').hidden&&!document.querySelector('#layerApply').disabled",180000);
   assert.equal(await evaluate("document.querySelectorAll('.layer-histogram').length"),1);
   assert.match(await evaluate("document.querySelector('#layerRasterFacts').textContent"),/UInt16.*NoData 0/);
   assert.ok(await evaluate("document.querySelector('[data-max]').valueAsNumber>255"),'Histogram must retain original 16-bit values');
   await evaluate("document.querySelector('#layerAuto').click()");await until("document.querySelector('#layerStatus').textContent==='Render updated'&&!document.querySelector('#layerApply').disabled");
   await evaluate("document.querySelector('#layerClose').click()");await evaluate(`(${gray}).querySelector('[data-action=remove-file]').click()`);await until(`!(${row('uint16-nodata.tif')})`);
  }
  if(process.argv.includes('--layer-details')){
   const color=await add('rgb-nodata.tif',fs.readFileSync(path.join(root,'tests/fixtures/layer-render/rgb-nodata.tif')),'image/tiff');
   await press(`(${color}).querySelector('summary')`);await press(`(${color}).querySelector('[data-action=details]')`);
   await until("document.querySelector('#layerDetails')&&!document.querySelector('#layerDetails').hidden&&document.querySelector('#layerRenderBody')&&!document.querySelector('#layerRenderBody').hidden&&!document.querySelector('#layerApply').disabled",180000);
   await evaluate("document.querySelector('#layerApply').click()");await until("document.querySelector('#layerStatus').textContent==='Render updated'&&!document.querySelector('#layerApply').disabled||document.querySelector('#layerStatus').dataset.error==='true'");
   assert.equal(await evaluate("document.querySelector('#layerStatus').dataset.error"),'false',await evaluate("document.querySelector('#layerStatus').textContent"));
   const pixels=await evaluate(`(async()=>{const image=document.querySelector('.leaflet-image-layer'),blob=await(await fetch(image.src)).blob(),bitmap=await createImageBitmap(blob),canvas=new OffscreenCanvas(bitmap.width,bitmap.height);try{canvas.getContext('2d').drawImage(bitmap,0,0);const p=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;let green=0,clear=0;for(let i=0;i<p.length;i+=4){if(p[i]===0&&p[i+1]===128&&p[i+2]===0&&p[i+3]===255)green++;if(!p[i+3])clear++;}return{green,clear};}finally{bitmap.close();canvas.width=canvas.height=1;}})()`);
   assert.ok(pixels.green>500&&pixels.clear>20,JSON.stringify(pixels));
   await evaluate("document.querySelector('#layerClose').click()");await evaluate(`(${color}).querySelector('[data-action=remove-file]').click()`);await until(`!(${row('rgb-nodata.tif')})`);
  }
  const jpegFixtures=[['gray-gcps.tif',path.join(root,'tests/fixtures/jpeg-tiff/gray-gcps.tif')],['rgb-affine.tif',path.join(root,'tests/fixtures/jpeg-tiff/rgb-affine.tif')]];
  if(process.env.GMD_BROWSER_JPEG_TIFF)jpegFixtures.push(['local-jpeg.tif',process.env.GMD_BROWSER_JPEG_TIFF]);
  const jpegResults=[];
  for(const [name,file] of jpegFixtures){
   const input=fs.readFileSync(file);let raster;
   if(name==='gray-gcps.tif'){
    blockCodec=true;await select(name,input,'image/tiff');await until(`Boolean((${row(name)})?.querySelector('[data-action=retry]'))`,180000);
    assert.match(await evaluate(`(${row(name)}).textContent`),/JPEG TIFF tools could not load/);
    assert.equal(await evaluate(`Boolean((${row(name)}).querySelector('[data-action=source]'))`),true);blockCodec=false;
    await evaluate(`(${row(name)}).querySelector('[data-action=retry]').click()`);await until(`Boolean((${row(name)})?.querySelector('[data-action=download]'))`,180000);raster=row(name);
   }else raster=await add(name,input,'image/tiff');
   const savedItem=await evaluate(`(async()=>{
    const adapter=${sharedAPI?`await GVSeaweedFiles.create({base:${JSON.stringify(sharedAPI)}})`:'await GVBrowserFiles.create()'};
    try{const item=await adapter.request('/api/uploads/'+(${row(name)}).dataset.upload),source=await adapter.readSource(item.id),hash=await crypto.subtle.digest('SHA-256',await source.arrayBuffer());
     return {status:item.status,attempt:item.attempt,sourceBytes:source.size,sourceHash:Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join(''),files:item.processed_files};
    }finally{await adapter.close?.();}
   })()`);
   assert.equal(savedItem.status,'completed');assert.equal(savedItem.sourceBytes,input.length);assert.equal(savedItem.sourceHash,require('node:crypto').createHash('sha256').update(input).digest('hex'));
   assert.equal(savedItem.files.length,1);assert.equal(savedItem.files[0].kind,'raster');assert.ok(savedItem.files[0].bbox.every(Number.isFinite));
   if(name==='gray-gcps.tif'){assert.equal(savedItem.attempt,2);const box=savedItem.files[0].bbox;assert.ok(box[0]>9.99&&box[2]<10.2&&box[1]>29.8&&box[3]<30.01,'GCP raster retains its synthetic geographic location');}
   if(name==='rgb-affine.tif'){const box=savedItem.files[0].bbox;assert.ok(Math.abs(box[0]-10)<.001&&Math.abs(box[3]-30)<.001,'RGB raster retains affine location');}
   await evaluate(`(${raster}).querySelector('[data-action=globe]').click()`);await until('GVApp.diagnostics().mapDisplay.scene.fileRasters===1',60000);
   await until(`(()=>{const v=window.__fileViewer;if(!v||v.camera._currentFlight||!v.scene.globe.tilesLoaded)return false;const layer=v.imageryLayers.get(v.imageryLayers.length-1);
    return v.scene.globe._surface._tilesToRender.some(t=>t.data?.imagery?.some(i=>i.readyImagery?.imageryLayer===layer&&i.readyImagery.texture));})()`,60000);
   if(name==='rgb-affine.tif'&&process.argv.includes('--layer-details')){
    await evaluate(`(${vector}).querySelector('[data-action=globe]').click()`);await until('GVApp.diagnostics().mapDisplay.scene.fileVectors===1');
    await require('./layer-details-cases.cjs')({page,evaluate,until,press,raster,vector});
    await evaluate("document.querySelector('#filesClearMap').click()");await until('GVApp.diagnostics().mapDisplay.scene.fileLayers===0');
   }
   jpegResults.push({name,completed:true,globe:true,originalPreserved:true,retry:savedItem.attempt===2});
   if(name==='local-jpeg.tif'&&process.env.GMD_BROWSER_JPEG_SCREENSHOT){const image=await page('Page.captureScreenshot',{format:'png'});fs.writeFileSync(process.env.GMD_BROWSER_JPEG_SCREENSHOT,Buffer.from(image.data,'base64'));}
   await evaluate(`(${raster}).querySelector('[data-action=remove-file]').click()`);await until(`!(${row(name)})&&GVApp.diagnostics().mapDisplay.scene.fileRasters===0`);
  }
  const saved=await evaluate('document.querySelectorAll("[data-upload]").length');assert.equal(saved,4);
  const completedWorkers=await evaluate('GVApp.diagnostics().directory.workers');assert.equal(completedWorkers.active,0);assert.ok(completedWorkers.created>=7);assert.equal(completedWorkers.created,completedWorkers.terminated);
  await evaluate(`(${row('browser-vector.geojson')}).querySelector('[data-action=globe]').click();(${row('browser-raster.tif')}).querySelector('[data-action=globe]').click()`);await until('GVApp.diagnostics().mapDisplay.scene.fileRasters===1&&GVApp.diagnostics().mapDisplay.scene.fileVectors===1');
  await until("!__fileViewer.camera._currentFlight&&__fileViewer.scene.globe.tilesLoaded",60000);
  await evaluate(`(${row('browser-raster.tif')}).querySelector('summary').click()`);await until(`(${row('browser-raster.tif')}).open`);
  if(process.env.GMD_BROWSER_FILES_DESKTOP_SCREENSHOT){const image=await page('Page.captureScreenshot',{format:'png'});fs.writeFileSync(process.env.GMD_BROWSER_FILES_DESKTOP_SCREENSHOT,Buffer.from(image.data,'base64'));}
  await page('Page.reload',{});await until(`document.querySelector('#filesStatus')?.textContent.startsWith(${JSON.stringify(storageStatus)})`);await until('document.querySelectorAll("[data-upload]").length===4');
  await until('GVApp.diagnostics().directory.loaded===2',60000);
  await evaluate("document.querySelector('#map3dToggle').click()");await until('GVApp.diagnostics().mapDisplay.scene.fileEntities===3&&GVApp.diagnostics().mapDisplay.scene.fileRasters===1',60000);
  assert.equal(await evaluate('document.querySelector("#aoiList").children.length'),aoiCount);
  await page('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});assert.equal(await evaluate('document.documentElement.scrollWidth'),390);
  await evaluate(`(${row('browser-raster.tif')}).querySelector('summary').click();(${row('browser-raster.tif')}).scrollIntoView({block:'nearest'})`);await until(`(${row('browser-raster.tif')}).open`);
  if(process.env.GMD_BROWSER_FILES_SCREENSHOT){const image=await page('Page.captureScreenshot',{format:'png'});fs.writeFileSync(process.env.GMD_BROWSER_FILES_SCREENSHOT,Buffer.from(image.data,'base64'));}
  await evaluate(`(${row('requires-native.ecw')}).querySelector('[data-action=remove-file]').click()`);await until('document.querySelectorAll("[data-upload]").length===3');
  const worker=await evaluate('GVApp.diagnostics().directory.workers');assert.equal(worker.active,0);assert.equal(worker.created,worker.terminated);
  assert.equal(apiRequests.some(v=>/ingestion|uploads|directories/.test(v)),false);assert.deepEqual(errors,[]);assert.deepEqual(fixtures,[]);
  console.log(JSON.stringify({ok:true,mode:sharedAPI?'seaweedfs':'static browser',projectPath:prefix,filesPersisted:saved,vectorEntities:3,raster:true,jpeg:jpegResults,zippedShapefile:true,unsafeArchive:true,layers:layerCount,cancelAndRetry:true,unsupportedOriginalPreserved:true,invalidCsv:true,reload:true,restoredLayers:true,delete:true,aoiUnchanged:true,fileDetails:true,keyboardDisclosure:true,quickMap:true,focusPreservedOnRefresh:true,nativeIndexedDB:!sharedAPI,workers:completedWorkers,workersAfterReload:worker,apiRequests:apiRequests.filter(v=>/ingestion|uploads|directories/.test(v)),runtimeErrors:errors,initialRequests}));
 });}finally{server.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
