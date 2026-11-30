/* A fresh browser profile reads completed files without an IndexedDB catalog. */
const assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {withChrome}=require('./chrome.cjs');
const root=path.resolve(__dirname,'../..');
const server=http.createServer((req,res)=>{
 if(req.url==='/'){res.setHeader('Content-Type','text/html');return res.end('<!doctype html><title>Storage probe</title><script src="/browser-files.js"></script><script src="/uploads.js"></script><script src="/seaweed-files.js"></script>');}
 if(!['/browser-files.js','/uploads.js','/seaweed-files.js'].includes(req.url)){res.writeHead(404);return res.end();}
 res.setHeader('Content-Type','application/javascript');res.end(fs.readFileSync(path.join(root,'frontend',req.url.slice(1))));
});
(async()=>{
 await new Promise(resolve=>server.listen(8127,'127.0.0.1',resolve));
 try{await withChrome(async({page,evaluate,until,errors})=>{
  await page('Page.navigate',{url:'http://127.0.0.1:8127/'});await until('Boolean(window.GVSeaweedFiles)');
  const result=await evaluate(`(async()=>{
   const local=await indexedDB.databases();if(local.some(d=>d.name==='geomap-directory-files'))throw Error('Expected a new browser profile');
   const api=await GVSeaweedFiles.create({base:${JSON.stringify(process.env.GMD_FILES_STORAGE_API)}});api.setToken(${JSON.stringify(process.env.GMD_FILES_ACCESS_TOKEN)});
   const folders=await api.request('/api/directories'),folder=folders.items.find(f=>f.name===${JSON.stringify(process.env.GMD_FILES_TEST_FOLDER||'Browser GIS')});if(!folder)throw Error('Shared directory missing');
   const items=(await api.request('/api/uploads?folder='+folder.id)).items,complete=items.filter(i=>i.status==='completed');
   for(const item of complete){const source=await api.readSource(item.id);if(source.size!==item.size)throw Error('Original differs');for(const file of item.processed_files)for(const artifact of file.artifacts){const blob=await api.readArtifact(item,file,artifact.role);if(blob.size!==artifact.size)throw Error('Artifact differs');}}
   return {files:items.length,completed:complete.length,workers:api.diagnostics().workers,localCatalog:local.some(d=>d.name==='geomap-directory-files')};
  })()`);
  assert.equal(result.files,3);assert.equal(result.completed,2);assert.equal(result.localCatalog,false);assert.equal(result.workers.created,0);assert.deepEqual(errors,[]);
  console.log(JSON.stringify({ok:true,freshBrowserProfile:true,...result,runtimeErrors:errors}));
 });}finally{server.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
