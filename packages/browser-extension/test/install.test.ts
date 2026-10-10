import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {install,readConnection,readDeviceConnection,extensionId} from '../src/install.js';
import {parseArgs} from '../src/cli.js';
function fixture(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'extension-install-test-'));
 const bundle=path.join(root,'bundle');fs.mkdirSync(bundle,{mode:0o700});
 fs.writeFileSync(path.join(bundle,'worker.js'),'// fixture');fs.writeFileSync(path.join(bundle,'manifest.json'),'{"manifest_version":3,"name":"Personal Assistant — Browser","version":"0.4.0","key":"SOURCE_SENTINEL"}');
 return {root,bundle,setup:(target:string)=>install(target,undefined,undefined,bundle)};
}
async function legacy(root:string,bundle:string,profile:string){
 const staging=path.join(root,'fixture-'+profile);
 await install(staging,undefined,undefined,bundle);const v=readDeviceConnection(staging);
 const destination=path.join(root,'delta',profile);fs.mkdirSync(destination,{recursive:true,mode:0o700});
 const extension=path.join(destination,'extension');fs.cpSync(path.join(staging,'extension'),extension,{recursive:true});fs.chmodSync(extension,0o700);
 const state={version:1,source:'delta',profile,token:v.token,port:v.port,publicKey:v.publicKey,extensionId:v.extensionId};
 fs.writeFileSync(path.join(destination,'connection.json'),JSON.stringify(state),{mode:0o600});
 fs.writeFileSync(path.join(extension,'config.js'),'// old installation');
 fs.rmSync(staging,{recursive:true,force:true});return {state,extension};
}
test('one device setup serves all aliases; repeats and bundle updates preserve its identity',async()=>{
 const {root,bundle,setup}=fixture();try{
  const first=path.join(root,'device-one'),second=path.join(root,'device-two');
  const a=await setup(first);assert.equal(a.created,true);
  const state=readDeviceConnection(first);assert.equal(state.extensionId,extensionId(state.publicKey));
  assert.notEqual(JSON.parse(fs.readFileSync(path.join(a.extension,'manifest.json'),'utf8')).key,'SOURCE_SENTINEL');
  for(const name of ['reload.html','reload.js']){
   assert.equal(fs.existsSync(path.join(a.extension,name)),false);
   fs.writeFileSync(path.join(a.extension,name),'obsolete update UI',{mode:0o600});
  }
  fs.writeFileSync(path.join(a.extension,'obsolete-reload.js'),'chrome.runtime.reload()',{mode:0o600});
  const beforeUpdate=fs.statSync(a.extension).ino;
  assert.equal((await setup(first)).changed,true);
  assert.equal(fs.statSync(a.extension).ino,beforeUpdate);assert.equal(fs.existsSync(path.join(a.extension,'obsolete-reload.js')),false);
  for(const name of ['reload.html','reload.js'])assert.equal(fs.existsSync(path.join(a.extension,name)),false);
  assert.deepEqual(readDeviceConnection(first),state);
  const again=await setup(first);assert.equal(again.created,false);assert.equal(again.changed,false);assert.equal(again.extension,a.extension);
  assert.deepEqual(readConnection(first,'delta','account_a'),state);assert.deepEqual(readConnection(first,'delta','account_b'),state);
  fs.writeFileSync(path.join(bundle,'worker.js'),'// updated fixture');
  assert.equal((await setup(first)).changed,true);
  assert.deepEqual(readDeviceConnection(first),state);
  const manifest=JSON.parse(fs.readFileSync(path.join(a.extension,'manifest.json'),'utf8'));
  assert.equal(manifest.key,state.publicKey);assert.equal(manifest.name,'Personal Assistant — Browser');
  assert.equal(manifest.version,'0.4.0');
  fs.writeFileSync(path.join(bundle,'manifest.json'),JSON.stringify({...manifest,name:'Personal Assistant — Hotels',version:'0.1.1'}));
  assert.equal((await setup(first)).changed,true);
  assert.deepEqual(readDeviceConnection(first),state);
  const updated=JSON.parse(fs.readFileSync(path.join(a.extension,'manifest.json'),'utf8'));
  assert.equal(updated.name,'Personal Assistant — Hotels');assert.equal(updated.version,'0.1.1');
  assert.equal(updated.key,state.publicKey);
  assert.match(fs.readFileSync(a.instructions,'utf8'),/Install Personal Assistant — Hotels once/);
  assert.equal((await setup(first)).changed,false);
  const config=fs.readFileSync(path.join(a.extension,'config.js'),'utf8');
  assert.ok(!config.includes('profile'));assert.ok(!config.includes('source'));
  for(const entry of fs.readdirSync(a.extension))assert.equal(fs.statSync(path.join(a.extension,entry)).mode&0o777,0o600);
  assert.deepEqual(fs.readdirSync(first).filter(name=>name.startsWith('.extension-')),[]);
  await setup(second);const other=readDeviceConnection(second);assert.notEqual(other.token,state.token);assert.notEqual(other.extensionId,state.extensionId);
  assert.ok(!JSON.stringify(a).includes(state.token));
  assert.equal(fs.statSync(path.join(first,'connection.json')).mode&0o777,0o600);
  for(const name of [undefined, '', '   ']){
   fs.writeFileSync(path.join(bundle,'manifest.json'),JSON.stringify({...manifest,name}));
   await assert.rejects(setup(first),{code:'BRIDGE_BUILD_REQUIRED'});
   assert.deepEqual(JSON.parse(fs.readFileSync(path.join(a.extension,'manifest.json'),'utf8')),updated);
   assert.deepEqual(readDeviceConnection(first),state);
  }
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('atomic publication includes caller-owned extension assets',async()=>{
 const {root,bundle}=fixture();try{
  const stateRoot=path.join(root,'state'),assets=new Map([['connect.html','first'],['sites.js','one']]);
  const first=await install(stateRoot,undefined,undefined,bundle,assets);assert.equal(first.changed,true);
  assert.equal(fs.readFileSync(path.join(first.extension,'connect.html'),'utf8'),'first');
  const before=fs.statSync(first.extension).ino;assets.set('connect.html','second');
  const second=await install(stateRoot,undefined,undefined,bundle,assets);assert.equal(second.changed,true);assert.equal(fs.statSync(second.extension).ino,before);
  assert.equal(fs.readFileSync(path.join(second.extension,'connect.html'),'utf8'),'second');assert.equal(fs.readFileSync(path.join(second.extension,'sites.js'),'utf8'),'one');
  fs.writeFileSync(path.join(second.extension,'stale-helper.js'),'chrome.runtime.reload()',{mode:0o600});
  const cleaned=await install(stateRoot,undefined,undefined,bundle,assets);assert.equal(cleaned.changed,true);
  assert.equal(fs.existsSync(path.join(cleaned.extension,'stale-helper.js')),false);
  assert.equal((await install(stateRoot,undefined,undefined,bundle,assets)).changed,false);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('reload assets remain caller-owned and are absent when an installation flavor does not supply them',async()=>{
 const {root,bundle}=fixture();try{
  const assets=new Map([['reload.html','<script src="reload.js"></script>'],['reload.js','// flight reload']]);
  const flights=await install(path.join(root,'flights'),undefined,undefined,bundle,assets);
  const hotels=await install(path.join(root,'hotels'),undefined,undefined,bundle,new Map([['connect.html','hotel connection']]));
  for(const [name,text] of assets){
   assert.equal(fs.readFileSync(path.join(flights.extension,name),'utf8'),text);
   assert.equal(fs.existsSync(path.join(hotels.extension,name)),false);
  }
  assert.equal((await install(path.join(root,'flights'),undefined,undefined,bundle,assets)).changed,false);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('setup recovers an interrupted extension swap and rejects built-in asset collisions',async()=>{
 const {root,bundle}=fixture();try{
  const stateRoot=path.join(root,'state'),first=await install(stateRoot,undefined,undefined,bundle);
  const backup=path.join(stateRoot,'.extension-backup-aaaaaaaaaaaaaaaa'),staging=path.join(stateRoot,'.extension-staging-bbbbbbbbbbbbbbbb');
  fs.renameSync(first.extension,backup);fs.mkdirSync(staging,{mode:0o700});fs.writeFileSync(path.join(staging,'partial'),'',{mode:0o600});
  const recovered=await install(stateRoot,undefined,undefined,bundle);assert.equal(recovered.changed,false);
  assert.equal(fs.existsSync(first.extension),true);assert.equal(fs.existsSync(backup),false);assert.equal(fs.existsSync(staging),false);
  const worker=fs.readFileSync(path.join(first.extension,'worker.js'),'utf8');
  await assert.rejects(install(stateRoot,undefined,undefined,bundle,new Map([['worker.js','override']])),{code:'BRIDGE_BUILD_REQUIRED'});
  assert.equal(fs.readFileSync(path.join(first.extension,'worker.js'),'utf8'),worker);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('setup serializes extension recovery and reclaims only a dead installer lock',async()=>{
 const {root,bundle}=fixture();try{
  const stateRoot=path.join(root,'state');await install(stateRoot,undefined,undefined,bundle);
  const lock=path.join(stateRoot,'.extension-install-lock');fs.mkdirSync(lock,{mode:0o700});fs.writeFileSync(path.join(lock,'owner'),String(process.pid),{mode:0o600});
  await assert.rejects(install(stateRoot,undefined,undefined,bundle),{code:'PROFILE_BUSY'});assert.equal(fs.existsSync(lock),true);
  fs.writeFileSync(path.join(lock,'owner'),'2147483647',{mode:0o600});
  assert.equal((await install(stateRoot,undefined,undefined,bundle)).changed,false);assert.equal(fs.existsSync(lock),false);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('one legacy installation migrates in place and preserves its connection without exposing secrets',async()=>{
 const {root,bundle,setup}=fixture();try{
  const stateRoot=path.join(root,'state');fs.mkdirSync(stateRoot,{mode:0o700});
  const old=await legacy(stateRoot,bundle,'account_a');
  assert.deepEqual(readConnection(stateRoot,'delta','account_a'),old.state);
  assert.throws(()=>readConnection(stateRoot,'delta','account_b'),{code:'BRIDGE_SETUP_REQUIRED'});
  // Merely reading the legacy connection never updates installed artifacts.
  assert.equal(fs.readFileSync(path.join(old.extension,'config.js'),'utf8'),'// old installation');
  const result=await setup(stateRoot);assert.equal(result.migrated,true);assert.equal(result.created,false);assert.equal(result.extension,old.extension);
  const current=readDeviceConnection(stateRoot);for(const key of ['token','port','publicKey','extensionId'] as const)assert.equal(current[key],old.state[key]);
  assert.deepEqual(readConnection(stateRoot,'delta','account_b'),current);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(stateRoot,'delta','account_a','connection.json'),'utf8')),old.state);
  assert.ok(!JSON.stringify(result).includes(old.state.token));assert.equal((await setup(stateRoot)).changed,false);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('multiple legacy installations require explicit selection; corrupt legacy state is never skipped',async()=>{
 const {root,bundle,setup}=fixture();try{
  const stateRoot=path.join(root,'state');fs.mkdirSync(stateRoot,{mode:0o700});
  const a=await legacy(stateRoot,bundle,'account_a'),b=await legacy(stateRoot,bundle,'account_b');
  await assert.rejects(setup(stateRoot),{code:'BRIDGE_MIGRATION_REQUIRED'});
  assert.equal(fs.existsSync(path.join(stateRoot,'connection.json')),false);
  const migrated=await install(stateRoot,'delta','account_b',bundle);assert.equal(migrated.extension,b.extension);
  assert.equal(fs.readFileSync(path.join(a.extension,'config.js'),'utf8'),'// old installation');
  await assert.rejects(install(stateRoot,'delta','account_a',bundle),{code:'BRIDGE_MIGRATION_REQUIRED'});
  // A corrupt device record cannot fall back to either intact legacy record.
  fs.writeFileSync(path.join(stateRoot,'connection.json'),'broken');
  assert.throws(()=>readConnection(stateRoot,'delta','account_a'),{code:'BRIDGE_STATE_INVALID'});
  fs.unlinkSync(path.join(stateRoot,'connection.json'));
  fs.writeFileSync(path.join(stateRoot,'delta','account_a','connection.json'),'broken');
  await assert.rejects(setup(stateRoot),{code:'BRIDGE_STATE_INVALID'});
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('concurrent initial setup publishes one complete identity; corrupt and linked state is preserved',async()=>{
 const {root,setup}=fixture();try{
  const stateRoot=path.join(root,'state');const runs=await Promise.all([setup(stateRoot),setup(stateRoot)]);
  assert.equal(runs.filter(r=>r.created).length,1);const original=readDeviceConnection(stateRoot);
  const file=path.join(stateRoot,'connection.json');fs.writeFileSync(file,'broken');
  await assert.rejects(setup(stateRoot),{code:'BRIDGE_STATE_INVALID'});assert.equal(fs.readFileSync(file,'utf8'),'broken');
  fs.unlinkSync(file);const elsewhere=path.join(root,'elsewhere');fs.writeFileSync(elsewhere,'do not change');fs.symlinkSync(elsewhere,file);
  await assert.rejects(setup(stateRoot),{code:'BRIDGE_STATE_INVALID'});assert.equal(fs.readFileSync(elsewhere,'utf8'),'do not change');
  fs.unlinkSync(file);fs.writeFileSync(file,JSON.stringify(original),{mode:0o600});
  const extension=path.join(stateRoot,'extension');fs.rmSync(extension,{recursive:true});fs.symlinkSync(path.join(root,'bundle'),extension);
  await assert.rejects(setup(stateRoot),{code:'BRIDGE_STATE_INVALID'});
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('relative paths, private modes and Git boundaries are enforced',async()=>{
 const {root,setup}=fixture();try{
  const stateRoot=path.join(root,'state');await setup(stateRoot);const original=readDeviceConnection(stateRoot),file=path.join(stateRoot,'connection.json');
  for(const extensionDirectory of ['../extension','/tmp/extension','delta/../extension','delta/a/b/extension','united/a/extension']){
   fs.writeFileSync(file,JSON.stringify({...original,extensionDirectory}));assert.throws(()=>readDeviceConnection(stateRoot),{code:'BRIDGE_STATE_INVALID'});
  }
  fs.writeFileSync(file,JSON.stringify(original));fs.chmodSync(file,0o644);assert.throws(()=>readDeviceConnection(stateRoot),{code:'BRIDGE_STATE_INVALID'});fs.chmodSync(file,0o600);
  fs.chmodSync(path.join(stateRoot,'extension'),0o755);assert.throws(()=>readDeviceConnection(stateRoot),{code:'BRIDGE_STATE_INVALID'});fs.chmodSync(path.join(stateRoot,'extension'),0o700);
  fs.mkdirSync(path.join(root,'.git'));await assert.rejects(setup(path.join(root,'another')),{code:'BRIDGE_STATE_IN_REPOSITORY'});
  const alias=path.join(os.tmpdir(),'extension-git-alias-'+process.pid);fs.symlinkSync(root,alias);
  try{await assert.rejects(setup(path.join(alias,'state')),{code:'BRIDGE_STATE_IN_REPOSITORY'});}finally{fs.unlinkSync(alias);}
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('setup is device-wide; operations still require explicit supported source and profile',()=>{
 assert.equal(parseArgs(['setup']).kind,'setup');
 assert.equal(parseArgs(['setup','--source','delta','--profile','old']).kind,'setup');
 for(const args of [['check'],['check','--source','delta'],['check','--profile','one'],['setup','--source','united','--profile','one'],['setup','--profile','one']])assert.throws(()=>parseArgs(args),{code:'INVALID_INPUT'});
});
