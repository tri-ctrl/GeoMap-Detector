/* Shared S3 storage with the same disposable processing worker as browser Files. */
(function(root){
'use strict';
async function create({base,fetcher=root.fetch.bind(root),process=root.GVBrowserFiles.processWorker}={}){
 const origin=new URL(base);if(!['http:','https:'].includes(origin.protocol)||origin.username||origin.password||origin.search||origin.hash)throw Error('Invalid shared storage API URL.');
 const apiURL=origin.href.replace(/\/+$/,''),tokenKey='gv_files_token:'+apiURL,sessionKey='gv_files_uploads:'+apiURL,active=new Map();
 let token='';try{token=root.sessionStorage.getItem(tokenKey)||'';}catch{}
 let extensions;
 const fail=message=>new Error(message),api={base:apiURL+':seaweedfs',mode:'seaweedfs',onUnauthorized:null};
 async function request(path,{method='GET',body,signal,keepalive=false}={}){
  const response=await fetcher(apiURL+path,{method,signal:signal?AbortSignal.any([signal,AbortSignal.timeout(120000)]):AbortSignal.timeout(120000),keepalive,
   headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(!response.ok){const data=await response.json().catch(()=>({})),error=fail(typeof data.detail==='string'?data.detail:'Shared storage returned HTTP '+response.status);error.status=response.status;if(response.status===401)api.onUnauthorized?.();throw error;}
  return response.json();
 }
 async function put(url,blob,signal){
  for(let attempt=0;attempt<3;attempt++){
   signal.throwIfAborted();
   try{const response=await fetcher(url,{method:'PUT',body:blob,headers:{'Content-Type':blob.type||'application/octet-stream'},signal:AbortSignal.any([signal,AbortSignal.timeout(120000)])});if(response.ok)return;if(response.status<500)throw Object.assign(fail('Storage upload returned HTTP '+response.status),{terminal:true});}
   catch(error){if(signal.aborted||error.terminal||attempt===2)throw error;}
   if(attempt===2)throw fail('Storage upload failed. Retry processing using the saved original.');
  }
 }
 async function read(url,size,signal){
  if(size>128*1048576)throw fail('File exceeds the browser download limit.');
  const response=await fetcher(url,{signal:signal?AbortSignal.any([signal,AbortSignal.timeout(120000)]):AbortSignal.timeout(120000)});
  if(!response.ok)throw fail('Stored file download returned HTTP '+response.status);
  if(Number(response.headers.get('Content-Length'))>128*1048576)throw fail('Stored file exceeds its download limit.');
  const blob=await response.blob();if(blob.size!==size)throw fail('Stored file size differs from the catalog.');return blob;
 }
 async function readSource(id,signal){const signed=await request('/api/uploads/'+id+'/source',{signal});return read(signed.url,signed.size,signal);}
 async function execute(row,file,signal,onProgress){
  const layers=await process(file,{signal,onProgress:(message,value)=>onProgress(message,30+value*.5),extensions});signal.throwIfAborted();
  const descriptions=layers.map(layer=>({name:layer.name,kind:layer.kind,bbox:layer.bbox||null,feature_count:layer.feature_count||null,message:layer.message||null,
   artifacts:layer.artifacts.map(a=>({role:a.role,size:a.blob.size,media_type:a.blob.type||'application/octet-stream'}))}));
  const signed=await request('/api/uploads/'+row.id+'/artifacts',{method:'POST',signal,body:{attempt:row.attempt,layers:descriptions}});
  const transfers=new AbortController(),transferSignal=AbortSignal.any([signal,transfers.signal]);let next=0;
  const uploads=Array.from({length:Math.min(3,signed.uploads.length)},async()=>{while(next<signed.uploads.length){const item=signed.uploads[next++];onProgress('Saving processed files to shared storage…',90);await put(item.url,layers[item.layer].artifacts[item.artifact].blob,transferSignal);}});
  try{await Promise.all(uploads);}catch(error){transfers.abort();await Promise.allSettled(uploads);throw error;}
  signal.throwIfAborted();onProgress('Finalizing shared files…',98);
  return request('/api/uploads/'+row.id+'/complete',{method:'POST',signal,body:{attempt:row.attempt}});
 }
 async function operation(id,signal,run){
  if(active.size)throw fail('Wait for the current file to finish processing.');
  const owner=new AbortController(),combined=signal?AbortSignal.any([signal,owner.signal]):owner.signal;active.set(id,owner);
  try{return await run(combined);}finally{active.delete(id);}
 }
 async function withFailure(row,run){
  try{return await run();}catch(error){await request('/api/uploads/'+row.id+'/fail',{method:'POST',keepalive:true,body:{attempt:row.attempt,error:error.name==='AbortError'?'Processing stopped. Retry using the shared original.':error.message}}).catch(()=>{});throw error;}
 }
 api.setToken=value=>{token=value.trim();try{token?root.sessionStorage.setItem(tokenKey,token):root.sessionStorage.removeItem(tokenKey);}catch{}};
 api.request=async(path,options={})=>{
  if(path.endsWith('/retry')&&options.method==='POST')return operation(path,options.signal,async signal=>{
   const row=await request(path,{...options,signal});return withFailure(row,async()=>execute(row,new File([await readSource(row.id,signal)],row.name,{type:row.media_type}),signal,()=>{}));
  });
  const result=await request(path,options);if(path==='/api/ingestion/health')extensions=result.extensions;return result;
 };
 api.add=async(file,{folder_id=null,signal,onProgress=()=>{}}={})=>{
  if(!file.size||file.size>128*1048576)throw fail('Browser processing supports files up to 128 MiB.');
  return operation('upload',signal,async current=>{
   if(!extensions)extensions=(await request('/api/ingestion/health',{signal:current})).extensions;
   const fingerprint=await root.GVUploads.fingerprint(file),key=(folder_id||'root')+':'+fingerprint;current.throwIfAborted();
   let sessions={};try{sessions=JSON.parse(root.localStorage.getItem(sessionKey)||'{}');}catch{}
   const id=sessions[key]||crypto.randomUUID();sessions[key]=id;try{root.localStorage.setItem(sessionKey,JSON.stringify(Object.fromEntries(Object.entries(sessions).slice(-200))));}catch{}
   let row=await request('/api/uploads',{method:'POST',signal:current,body:{id,name:file.name,size:file.size,media_type:file.type||'application/octet-stream',folder_id}});
   if(row.status==='uploading'){onProgress('Saving original file to shared storage…',10);await put(row.upload_url,file,current);row=await request('/api/uploads/'+id+'/source-complete',{method:'POST',signal:current});}
   else if(row.status==='failed')row=await request('/api/uploads/'+id+'/retry',{method:'POST',signal:current});
   delete sessions[key];try{root.localStorage.setItem(sessionKey,JSON.stringify(sessions));}catch{}
   if(['completed','stored'].includes(row.status))return row;
   return withFailure(row,()=>execute(row,file,current,onProgress));
  });
 };
 api.remove=id=>request('/api/uploads/'+id,{method:'DELETE'});
 api.readSource=readSource;
 api.readArtifact=async(item,file,role,signal)=>{const current=await request('/api/uploads/'+item.id,{signal});if(current.attempt!==item.attempt)throw fail('This processed layer was replaced. Refresh Files.');const signed=await request(`/api/uploads/${item.id}/files/${file.id}/${role}`,{signal});return read(signed.url,signed.size,signal);};
 api.suspend=()=>{for(const owner of active.values())owner.abort();};
 api.diagnostics=()=>({active:active.size,workers:root.GVBrowserFiles.workerDiagnostics()});
 return api;
}
root.GVSeaweedFiles={create};
})(typeof window!=='undefined'?window:globalThis);
