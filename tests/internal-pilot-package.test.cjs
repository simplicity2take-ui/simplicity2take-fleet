const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {build}=require('../tools/build-internal-pilot-package.cjs');
test('offline pilot index, seven scenarios and integrity manifest',()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-pilot-'));
  try{
    const dest=path.join(tmp,'package'),commit='a'.repeat(40);
    assert.throws(()=>build(dest,'bad'),/SHA integral/);
    const m=build(dest,commit);
    assert.equal(m.commit,commit);
    assert.equal(m.environment,'offline-synthetic');
    assert.equal(m.productionAuthorization,false);
    assert.equal(m.files.length,8);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dest,'manifest.json'),'utf8')),m);
    const index=fs.readFileSync(path.join(dest,'index.html'),'utf8');
    for(const entry of m.files){
      const bytes=fs.readFileSync(path.join(dest,entry.file));
      assert.equal(bytes.length,entry.bytes);
      assert.equal(createHash('sha256').update(bytes).digest('hex'),entry.sha256);
      assert.match(bytes.toString('utf8'),/connect-src 'none'/);
      assert.doesNotMatch(bytes.toString('utf8'),/sb_publishable_|https?:\/\/[^"' ]+\.supabase\.co|https:\/\/fleet\.simplicity2take\.com/i);
      if(entry.file!=='index.html')assert.ok(index.includes('href="'+entry.file+'"'));
    }
    assert.throws(()=>build(dest,commit),/já existe/);
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
