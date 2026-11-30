const assert=require('node:assert/strict'),test=require('node:test');
const {deploymentConfig}=require('../scripts/write_ingestion_config.cjs');
test('Pages ingestion configuration accepts remote HTTPS without embedding credentials',()=>{
 assert.equal(deploymentConfig('https://upload.example.test/').api_url,'https://upload.example.test');
 assert.equal(deploymentConfig('').api_url,'');
 assert.equal(deploymentConfig('').mode,'browser');
 assert.equal(deploymentConfig('https://upload.example.test').mode,'remote');
 for(const url of ['http://upload.example.test','https://user:password@example.test','https://localhost','https://example.test?token=secret'])assert.throws(()=>deploymentConfig(url));
});
test('SeaweedFS mode requires an explicit public API and preserves browser mode defaults',()=>{
 assert.deepEqual(deploymentConfig('https://files.example.test/','seaweedfs'),{mode:'seaweedfs',api_url:'https://files.example.test'});
 assert.throws(()=>deploymentConfig('','seaweedfs'),/requires INGESTION_API_URL/);
 assert.throws(()=>deploymentConfig('https://files.example.test','unknown'),/FILES_STORAGE_MODE/);
 assert.throws(()=>deploymentConfig('http://localhost:8128','seaweedfs'),/public HTTPS/);
});
