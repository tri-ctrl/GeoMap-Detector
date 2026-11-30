/* Native navigation, disclosure, map resize, saved output and responsive layout. */
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
module.exports=async({page,evaluate,until,errors,result})=>{
 const out=result.workspace={},screens=path.resolve(__dirname,'../../outputs/workspace-design');fs.mkdirSync(screens,{recursive:true});
 async function click(selector){const p=await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);await page('Input.dispatchMouseEvent',{type:'mousePressed',...p,button:'left',clickCount:1});await page('Input.dispatchMouseEvent',{type:'mouseReleased',...p,button:'left',clickCount:1});if(selector.startsWith('[data-tab='))await until(`document.querySelector(${JSON.stringify(selector)}).getAttribute('aria-selected')==='true'`);}
 async function key(key,code=key){await page('Input.dispatchKeyEvent',{type:'keyDown',key,code});await page('Input.dispatchKeyEvent',{type:'keyUp',key,code});}
 async function shot(name){const p=await evaluate("(()=>{const r=document.querySelector('.workspace-heading').getBoundingClientRect();return{x:r.left+40,y:r.top+20}})()");await page('Input.dispatchMouseEvent',{type:'mouseMoved',...p});await evaluate('new Promise(r=>setTimeout(r,240))');const image=await page('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(screens,name+'.png'),Buffer.from(image.data,'base64'));}
 out.styles=await evaluate(`({loaded:[...document.styleSheets].some(s=>s.href?.endsWith('/workspace.css')),first:document.querySelector('.rail [data-tab]').dataset.tab,title:document.querySelector('#panelTitle').textContent})`);
 assert.equal(out.styles.loaded,true);assert.equal(out.styles.first,'files');
 await evaluate("document.querySelector('.rail [data-tab=aoi]').focus()");await key('Home');await until("document.querySelector('#filesStatus').textContent==='On this device'");
 assert.equal(await evaluate("document.activeElement.dataset.tab"),'files');assert.equal(await evaluate("document.querySelectorAll('.rail [data-tab][tabindex=\"0\"]').length"),1);
 assert.equal(await evaluate("document.querySelector('#fileUploadPanel').open"),true);
 await key('End');assert.equal(await evaluate("document.activeElement.dataset.tab"),'exp');assert.equal(await evaluate("document.querySelector('#tab-exp .advanced-card').open"),false);
 out.panels=[];
 for(const id of ['aoi','img','det','res','ann','trn','exp']){
  await click(`[data-tab=${id}]`);
  const details=await evaluate(`(()=>{const t=document.querySelector('#tab-${id}');return{tab:${JSON.stringify(id)},visibleLongParagraphs:[...t.querySelectorAll('p')].filter(e=>e.checkVisibility()&&e.textContent.length>180).length,overflow:t.scrollWidth>t.clientWidth+1}})()`);
  assert.equal(details.visibleLongParagraphs,0,JSON.stringify(details));assert.equal(details.overflow,false,JSON.stringify(details));out.panels.push(details);
 }
 await click('[data-tab=det]');assert.equal(await evaluate("document.querySelector('#tab-det .advanced-card').open"),false);
 await evaluate("document.querySelector('#rasterMemory').value='1';document.querySelector('#rasterMemory').dispatchEvent(new Event('change'))");
 await until("document.querySelector('#tab-det .advanced-card').open&&document.querySelector('#runBtn').disabled");
 out.invalidLimitsVisible=await evaluate("document.querySelector('#allocationPreflight').checkVisibility()");assert.equal(out.invalidLimitsVisible,true);
 await evaluate("document.querySelector('#rasterMemory').value='512';document.querySelector('#rasterMemory').dispatchEvent(new Event('change'));document.querySelector('#tab-det .advanced-card').open=false;GVEngine.loadModel=async spec=>({...__model,key:spec.key,provider:'fixture',fingerprint:'sha256:'+'f'.repeat(64),session:{...__model.session,release:async()=>{}}})");
 await click('#runBtn');await until("document.querySelector('#queueStatus').textContent==='Idle · 0/10 queued'&&document.querySelector('#resTable tbody tr[data-i]')");
 await click('[data-tab=res]');await click('#resTable tbody tr[data-i]');await until('GVApp.diagnostics().views.active===1&&!GVApp.diagnostics().views.loading');
 await click('[data-tab=ann]');out.savedResult=await evaluate('GVApp.diagnostics().views.active');assert.equal(out.savedResult,1);
 await click('[data-tab=det]');await evaluate("document.querySelector('#tab-det').scrollTop=0");await shot('desktop-detect');
 await click('[data-tab=aoi]');
 await evaluate(`(()=>{const make=L.Map.prototype.invalidateSize;L.Map.prototype.invalidateSize=function(...args){window.__workspaceMap=this;return make.apply(this,args)}})()`);
 const beforeWidth=await evaluate("document.querySelector('.mapwrap').clientWidth");
 await click('#panelCollapse');await until("document.querySelector('.app').classList.contains('panel-collapsed')&&Boolean(window.__workspaceMap)");
 await evaluate('new Promise(r=>setTimeout(r,250))');
 out.collapsed=await evaluate(`({width:document.querySelector('.mapwrap').clientWidth,inert:document.querySelector('#workspacePanel').inert,focus:document.activeElement.dataset.tab,center:__workspaceMap.getCenter(),zoom:__workspaceMap.getZoom()})`);
 assert.ok(out.collapsed.width>beforeWidth+250);assert.equal(out.collapsed.inert,true);assert.equal(out.collapsed.focus,'aoi');
 await click('[data-tab=aoi]');await until("!document.querySelector('.app').classList.contains('panel-collapsed')");await evaluate('new Promise(r=>setTimeout(r,250))');
 const restored=await evaluate('({center:__workspaceMap.getCenter(),zoom:__workspaceMap.getZoom()})');assert.ok(Math.abs(restored.center.lat-out.collapsed.center.lat)<1e-7);assert.ok(Math.abs(restored.center.lng-out.collapsed.center.lng)<1e-7);assert.equal(restored.zoom,out.collapsed.zoom);
 await click('[data-tab=det]');await click('#themeBtn');out.dark=await evaluate('document.documentElement.dataset.theme');assert.equal(out.dark,'dark');await shot('desktop-dark');
 await click('#themeBtn');
 out.responsive=[];
 for(const [width,height] of [[390,844],[844,390],[390,420]]){
  await page('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  for(const id of ['files','aoi','img','det','res','ann','trn','exp']){
   await click(`[data-tab=${id}]`);
   const state=await evaluate(`(()=>{const rail=document.querySelector('.rail').getBoundingClientRect(),p=document.querySelector('.panel').getBoundingClientRect(),m=document.querySelector('.mapwrap').getBoundingClientRect();return{width:innerWidth,height:innerHeight,tab:${JSON.stringify(id)},overflow:document.documentElement.scrollWidth>innerWidth,railInside:rail.bottom<=innerHeight+1&&rail.left>=0&&rail.right<=innerWidth+1,panelInside:p.bottom<=innerHeight+1&&p.right<=innerWidth+1,mapInside:m.top>=0&&m.right<=innerWidth+1}})()`);
   assert.equal(state.overflow,false,JSON.stringify(state));assert.equal(state.railInside,true,JSON.stringify(state));assert.equal(state.panelInside,true,JSON.stringify(state));assert.equal(state.mapInside,true,JSON.stringify(state));out.responsive.push(state);
  }
  if(width===390&&height===844){await click('[data-tab=det]');await evaluate("document.querySelector('#tab-det').scrollTop=0");await shot('mobile-detect');}
 }
 await page('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
 out.reducedMotion=await evaluate("({animation:getComputedStyle(document.querySelector('.tab.on')).animationDuration,transition:getComputedStyle(document.querySelector('.rail button')).transitionDuration})");
 assert.equal(out.reducedMotion.animation,'0s');assert.equal(out.reducedMotion.transition,'0s');assert.deepEqual(errors,[]);
 out.keyboard=true;out.disclosure=true;out.mapResize=true;out.screenshots=['desktop-detect.png','desktop-dark.png','mobile-detect.png'];out.runtimeErrors=errors;
};
