// HOME is replaced before any module derives a path from it (rule 11).
import './fixtures/legacy-install/isolated-home.js';
import test, {afterEach, mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {install,readConnection,readDeviceConnection,extensionId,privateRead,withInstallLock,inspectInstallLock} from '../src/install.js';
import {createHash} from 'node:crypto';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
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
test('a legacy installation under a dotted profile alias is read and migrated; a malformed alias is not a candidate',async()=>{
 const {root,bundle,setup}=fixture();try{
  const stateRoot=path.join(root,'state');fs.mkdirSync(stateRoot,{mode:0o700});
  const old=await legacy(stateRoot,bundle,'lifeng.wei');
  const malformed=path.join(stateRoot,'delta','a..b');fs.mkdirSync(malformed,{mode:0o700});fs.writeFileSync(path.join(malformed,'connection.json'),'broken',{mode:0o600});
  assert.deepEqual(readConnection(stateRoot,'delta','lifeng.wei'),old.state);
  assert.throws(()=>readConnection(stateRoot,'delta','a..b'),{code:'INVALID_INPUT'});
  const result=await setup(stateRoot);assert.equal(result.migrated,true);assert.equal(result.extension,old.extension);
  assert.equal(readDeviceConnection(stateRoot).extensionDirectory,'delta/lifeng.wei/extension');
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

// Ruling 5 Q7: the shared read-only reader accepts an installed extension directory at
// exactly 0700 or exactly 0500; every create/pre-write/write path keeps exact 0700.
function treeState(dir:string):Record<string,string>{
 const out:Record<string,string>={};
 const walk=(d:string,prefix:string)=>{for(const name of fs.readdirSync(d).sort()){
  const file=path.join(d,name),rel=prefix+name,stat=fs.lstatSync(file),mode=(stat.mode&0o7777).toString(8);
  if(stat.isSymbolicLink())out[rel]='link '+fs.readlinkSync(file);
  else if(stat.isDirectory()){out[rel]='dir '+mode;const readable=(stat.mode&0o500)===0o500;if(!readable)fs.chmodSync(file,0o700);try{walk(file,rel+'/');}finally{if(!readable)fs.chmodSync(file,stat.mode&0o7777);}}
  else{const readable=(stat.mode&0o400)!==0;if(!readable)fs.chmodSync(file,0o600);try{out[rel]='file '+mode+' '+createHash('sha256').update(fs.readFileSync(file)).digest('hex');}finally{if(!readable)fs.chmodSync(file,stat.mode&0o7777);}}
 }};
 walk(dir,'');return out;
}
function protectTree(extension:string,directoryMode=0o500,fileMode=0o400){for(const name of fs.readdirSync(extension))fs.chmodSync(path.join(extension,name),fileMode);fs.chmodSync(extension,directoryMode);}
function unprotectTree(extension:string){if(!fs.existsSync(extension)||fs.lstatSync(extension).isSymbolicLink())return;fs.chmodSync(extension,0o700);for(const name of fs.readdirSync(extension))fs.chmodSync(path.join(extension,name),0o600);}
test('Q7 read-only connection readers accept an installed extension directory at exactly 0700 or 0500 and nothing else',async()=>{
 const {root,setup}=fixture();try{
  const stateRoot=path.join(root,'state'),result=await setup(stateRoot),original=readDeviceConnection(stateRoot);
  for(const mode of [0o700,0o500]){
   protectTree(result.extension,mode,mode===0o500?0o400:0o600);
   assert.deepEqual(readDeviceConnection(stateRoot),original,mode.toString(8));
   assert.deepEqual(readConnection(stateRoot,'delta','any'),original,mode.toString(8));
   unprotectTree(result.extension);
  }
  for(const mode of [0o750,0o555,0o705,0o755,0o600,0o400,0o000,0o550,0o501]){
   fs.chmodSync(result.extension,mode);
   assert.throws(()=>readDeviceConnection(stateRoot),{code:'BRIDGE_STATE_INVALID'},mode.toString(8));
   assert.throws(()=>readConnection(stateRoot,'delta','any'),{code:'BRIDGE_STATE_INVALID'},mode.toString(8));
   fs.chmodSync(result.extension,0o700);
  }
  // A symlinked extension directory is rejected even when its target is a valid 0500 or 0700 directory.
  const moved=path.join(root,'moved-extension');fs.renameSync(result.extension,moved);fs.symlinkSync(moved,result.extension);
  for(const mode of [0o700,0o500]){fs.chmodSync(moved,mode);assert.throws(()=>readDeviceConnection(stateRoot),{code:'BRIDGE_STATE_INVALID'});fs.chmodSync(moved,0o700);}
  fs.unlinkSync(result.extension);fs.renameSync(moved,result.extension);
  assert.deepEqual(readDeviceConnection(stateRoot),original);
  // Ownership, type and ancestor checks are unchanged: the connection root itself keeps exact 0700.
  for(const mode of [0o500,0o750]){fs.chmodSync(stateRoot,mode);assert.throws(()=>readDeviceConnection(stateRoot),{code:'BRIDGE_STATE_INVALID'},'root '+mode.toString(8));fs.chmodSync(stateRoot,0o700);}
  fs.rmSync(result.extension,{recursive:true});fs.writeFileSync(result.extension,'',{mode:0o600});
  assert.throws(()=>readDeviceConnection(stateRoot),{code:'BRIDGE_STATE_INVALID'});
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('Q7 privateRead keeps its exact-0600 rule for files inside a protected extension directory',async()=>{
 const {root,setup}=fixture();try{
  const stateRoot=path.join(root,'state'),result=await setup(stateRoot);
  protectTree(result.extension);
  for(const name of fs.readdirSync(result.extension))assert.throws(()=>privateRead(path.join(result.extension,name),2*1024*1024),{code:'BRIDGE_STATE_INVALID'},name);
  assert.equal(JSON.parse(privateRead(path.join(stateRoot,'connection.json'))).version,2);
  unprotectTree(result.extension);
 }finally{unprotectTree(path.join(root,'state','extension'));fs.rmSync(root,{recursive:true,force:true});}
});
test('Q7 install refuses a protected extension tree before changing any file in it and creates no swap names',async()=>{
 const {root,bundle,setup}=fixture();try{
  const stateRoot=path.join(root,'state'),result=await setup(stateRoot);
  fs.writeFileSync(path.join(bundle,'worker.js'),'// changed fixture');
  for(const [directoryMode,fileMode] of [[0o500,0o400],[0o500,0o600],[0o700,0o400]] as const){
   protectTree(result.extension,directoryMode,fileMode);
   const before=treeState(stateRoot);
   await assert.rejects(install(stateRoot,undefined,undefined,bundle),{code:'BRIDGE_STATE_INVALID'},directoryMode.toString(8)+'/'+fileMode.toString(8));
   assert.deepEqual(treeState(stateRoot),before,directoryMode.toString(8)+'/'+fileMode.toString(8));
   assert.deepEqual(fs.readdirSync(stateRoot).filter(name=>/^\.extension-(?:staging|backup)-/.test(name)),[]);
   unprotectTree(result.extension);
  }
  // Flights-style installs stay 0700/0600 and still update in place once unprotected.
  assert.equal((await install(stateRoot,undefined,undefined,bundle)).changed,true);
  assert.equal(fs.statSync(result.extension).mode&0o777,0o700);
  for(const name of fs.readdirSync(result.extension))assert.equal(fs.statSync(path.join(result.extension,name)).mode&0o777,0o600);
 }finally{unprotectTree(path.join(root,'state','extension'));fs.rmSync(root,{recursive:true,force:true});}
});
test('Q7 the 0500 allowance applies only to the extension directory, not to legacy delta ancestors',async()=>{
 const {root,bundle}=fixture();try{
  const {extension}=await legacy(root,bundle,'old');await install(root,'delta','old',bundle);
  const parent=path.dirname(extension);
  fs.chmodSync(extension,0o500);assert.equal(readDeviceConnection(root).extensionDirectory,'delta/old/extension');fs.chmodSync(extension,0o700);
  fs.chmodSync(parent,0o500);assert.throws(()=>readDeviceConnection(root),{code:'BRIDGE_STATE_INVALID'});fs.chmodSync(parent,0o700);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('install refuses any 1.0 transition marker before lock, identity, connection or extension mutation',async()=>{
 const f=await stateRootFixture();try{
  const marker=path.join(f.stateRoot,'hotels-connector-transition.json');
  for(const phase of ['identity-pending','prepared','release-writing','complete','malformed']){
   fs.writeFileSync(marker,phase==='malformed'?'{':JSON.stringify({kind:'install',phase})+'\n',{mode:0o600});
   const before=treeState(f.stateRoot);
   await assert.rejects(install(f.stateRoot,undefined,undefined,f.bundle),{code:'BRIDGE_STATE_INVALID'},phase);
   assert.deepEqual(treeState(f.stateRoot),before,phase);
   assert.equal(fs.existsSync(f.lock),false,phase+': canonical lock was never published');
   assert.deepEqual(lockTemps(f.stateRoot),[],phase+': no temporary lock entry');
   fs.rmSync(marker);
  }
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});

// N9a-3 fixes 1-2: install-lock acquisition serialized by the crash-released OS lock;
// numeric owners reclaimed only on ESRCH under it; ambiguous legacy state fails closed and
// requires manual operator removal. Real child processes, real elapsed time.
const installModule=fileURLToPath(new URL('../src/install.ts',import.meta.url));
const lockTemps=(root:string)=>fs.readdirSync(root).filter(name=>/^\.extension-install-lock\./.test(name));
function child(script:string,root:string){
 return spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',script,root],{encoding:'utf8',timeout:60000,env:{...process.env}});
}
function live(script:string,root:string){
 const proc=spawn(process.execPath,['--import','tsx','--input-type=module','-e',script,root],{stdio:['pipe','pipe','pipe']});
 liveChildren.add(proc);
 let out='';proc.stdout.on('data',d=>{out+=String(d);});
 const exited=new Promise<number|null>(resolve=>proc.once('exit',code=>resolve(code)));
 const until=(text:string)=>new Promise<void>((resolve,reject)=>{const check=()=>{if(out.includes(text)){proc.stdout.off('data',check);resolve();}};proc.stdout.on('data',check);check();void exited.then(code=>reject(new Error('child exited '+code+' before '+text+' '+out)));});
 return {proc,until,exited,output:()=>out};
}
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
const liveChildren=new Set<ReturnType<typeof spawn>>();
afterEach(()=>{for(const proc of liveChildren)if(proc.exitCode===null&&proc.signalCode===null)proc.kill('SIGKILL');liveChildren.clear();});
async function stateRootFixture(){const f=fixture();const stateRoot=path.join(f.root,'state');await install(stateRoot,undefined,undefined,f.bundle);return {...f,stateRoot,lock:path.join(stateRoot,'.extension-install-lock')};}
test('install lock: a process that exits after writing its owner but before publishing leaves no lock; the next acquisition clears its temp',async()=>{
 const f=await stateRootFixture();try{
  const result=child(`import fs from 'node:fs';const m=await import(${JSON.stringify(installModule)});
   const rename=fs.renameSync;fs.renameSync=(a,b)=>{if(String(b).endsWith('.extension-install-lock'))process.exit(7);return rename(a,b);};
   await m.withInstallLock(process.argv[1],()=>{throw new Error('unreachable');});`,f.stateRoot);
  assert.equal(result.status,7,result.stderr);
  assert.equal(fs.existsSync(f.lock),false);assert.equal(lockTemps(f.stateRoot).length,1);
  assert.equal((await install(f.stateRoot,undefined,undefined,f.bundle)).changed,false);
  assert.deepEqual(lockTemps(f.stateRoot),[]);assert.equal(fs.existsSync(f.lock),false);
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});
test('install lock: real SIGKILL before and during publication owner write leaves recoverable .new temps',async()=>{
 const f=await stateRootFixture();try{
  const scripts=[
   `import fs from 'node:fs';import path from 'node:path';const original=fs.mkdirSync.bind(fs);
    fs.mkdirSync=(file,options)=>{const result=original(file,options);if(/^\\.extension-install-lock\\.new-[a-f0-9]{16}$/.test(path.basename(String(file))))process.kill(process.pid,'SIGKILL');return result;};`,
   `import fs from 'node:fs';import path from 'node:path';const original=fs.writeFileSync.bind(fs);
    fs.writeFileSync=(file,data,options)=>{if(path.basename(String(file))==='owner'&&/^\\.extension-install-lock\\.new-[a-f0-9]{16}$/.test(path.basename(path.dirname(String(file))))){const fd=fs.openSync(file,'wx',0o600);fs.writeSync(fd,String(data).slice(0,1));process.kill(process.pid,'SIGKILL');}return original(file,data,options);};`,
  ];
  for(const script of scripts){
   const result=child(`${script}const m=await import(${JSON.stringify(installModule)});await m.withInstallLock(process.argv[1],()=>{});`,f.stateRoot);
   assert.equal(result.signal,'SIGKILL',result.stderr);
   const publications=fs.readdirSync(f.stateRoot).filter(name=>/^\.extension-install-lock\.new-[a-f0-9]{16}$/.test(name));
   assert.equal(publications.length,1);assert.equal(fs.existsSync(f.lock),false);
   let recovered=false;
   for(let attempt=0;attempt<20&&!recovered;attempt++)try{assert.equal((await install(f.stateRoot,undefined,undefined,f.bundle)).changed,false);recovered=true;}
   catch(error){if((error as {code?:string}).code!=='PROFILE_BUSY')throw error;await sleep(250);}
   assert.ok(recovered);assert.deepEqual(lockTemps(f.stateRoot),[]);assert.equal(fs.existsSync(f.lock),false);
  }
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});
test('install lock: ambiguous or live moved-aside locks are never recursively deleted',async()=>{
 const f=await stateRootFixture();try{
  const temp=path.join(f.stateRoot,'.extension-install-lock.moved-0123456789abcdef');
  for(const owner of ['',String(process.pid)]){
   fs.mkdirSync(temp,{mode:0o700});fs.writeFileSync(path.join(temp,'owner'),owner,{mode:0o600});
   const inode=fs.statSync(temp).ino;
   await assert.rejects(withInstallLock(f.stateRoot,()=>assert.fail('moved lock must not be entered')),error=>(error as {code?:string;message?:string}).code==='BRIDGE_STATE_INVALID'&&
    /confirm that no 0\.3 command is running/i.test(String((error as Error).message))&&String((error as Error).message).includes(temp));
   assert.equal(fs.statSync(temp).ino,inode);assert.equal(fs.readFileSync(path.join(temp,'owner'),'utf8'),owner);
   assert.equal(fs.existsSync(f.lock),false,'refusal creates no canonical lock');
   fs.rmSync(temp,{recursive:true});
  }
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});
test('install lock: raw preflight filesystem errors are translated to the fixed bridge error set',async()=>{
 const f=await stateRootFixture();try{
  const marker=path.join(f.stateRoot,'hotels-connector-transition.json'),before=fs.readdirSync(f.stateRoot).sort(),original=fs.lstatSync;
  const spy=mock.method(fs,'lstatSync',((file:fs.PathLike,...args:unknown[])=>{if(String(file)===marker)throw Object.assign(new Error('synthetic fs failure'),{code:'EIO'});return (original as (...values:unknown[])=>unknown)(file,...args);}) as typeof fs.lstatSync);
  try{await assert.rejects(install(f.stateRoot,undefined,undefined,f.bundle),{code:'BRIDGE_STATE_INVALID'});}
  finally{spy.mock.restore();}
  assert.deepEqual(fs.readdirSync(f.stateRoot).sort(),before);assert.equal(fs.existsSync(f.lock),false);
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});
test('install lock: a real SIGKILL while holding the locks releases the OS lock; the dead numeric owner is then reclaimed',async()=>{
 const f=await stateRootFixture();try{
  const result=child(`const m=await import(${JSON.stringify(installModule)});
   await m.withInstallLock(process.argv[1],()=>{process.kill(process.pid,'SIGKILL');});`,f.stateRoot);
  assert.equal(result.signal,'SIGKILL',result.stderr);
  const owner=fs.readFileSync(path.join(f.lock,'owner'),'utf8');assert.match(owner,/^\d+$/);
  assert.equal(inspectInstallLock(f.stateRoot).kind,'dead');
  let reclaimed=false;
  for(let attempt=0;attempt<20&&!reclaimed;attempt++){
   try{assert.equal((await install(f.stateRoot,undefined,undefined,f.bundle)).changed,false);reclaimed=true;}
   catch(error){if((error as {code?:string}).code!=='PROFILE_BUSY')throw error;await sleep(250);} // the helper may still be exiting
  }
  assert.ok(reclaimed);assert.equal(fs.existsSync(f.lock),false);
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});
test('install lock: concurrent reclaimers of one dead owner never produce two holders (reviewer reproduction 1)',async()=>{
 const f=await stateRootFixture();try{
  fs.mkdirSync(f.lock,{mode:0o700});fs.writeFileSync(path.join(f.lock,'owner'),'2147483647',{mode:0o600});
  const log=path.join(f.root,'holders.log');fs.writeFileSync(log,'');
  const script=`import fs from 'node:fs';const m=await import(${JSON.stringify(installModule)});
   try{await m.withInstallLock(process.argv[1],()=>{fs.appendFileSync(${JSON.stringify(log)},'enter '+process.pid+'\\n');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,700);fs.appendFileSync(${JSON.stringify(log)},'exit '+process.pid+'\\n');});process.stdout.write('held\\n');}
   catch(error){process.stdout.write('refused '+error.code+'\\n');}`;
  const contenders=[live(script,f.stateRoot),live(script,f.stateRoot),live(script,f.stateRoot),live(script,f.stateRoot)];
  await Promise.all(contenders.map(c=>c.exited));
  const lines=fs.readFileSync(log,'utf8').trim().split('\n').filter(Boolean);
  let inside=0;for(const line of lines){inside+=line.startsWith('enter')?1:-1;assert.ok(inside<=1,'two simultaneous holders: '+lines.join(','));}
  assert.equal(inside,0);
  assert.ok(contenders.some(c=>c.output().includes('held')));
  for(const c of contenders)assert.match(c.output(),/held|refused PROFILE_BUSY/);
  assert.equal(fs.existsSync(f.lock),false);assert.deepEqual(lockTemps(f.stateRoot),[],'no lock is stranded under a temporary name');
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});
test('install lock: a paused old-style writer with an open empty owner is never displaced, even after real elapsed time (reviewer reproduction 2)',async()=>{
 const f=await stateRootFixture();try{
  const writer=live(`import fs from 'node:fs';import path from 'node:path';
   const d=path.join(process.argv[1],'.extension-install-lock');fs.mkdirSync(d,{mode:0o700});const fd=fs.openSync(path.join(d,'owner'),'wx',0o600);
   process.stdout.write('paused\\n');
   process.stdin.once('data',()=>{fs.writeSync(fd,String(process.pid));fs.closeSync(fd);process.stdout.write('holding\\n');
    process.stdin.once('data',()=>{fs.rmSync(d,{recursive:true});process.stdout.write('released\\n');process.exit(0);});});`,f.stateRoot);
  await writer.until('paused');
  await sleep(2600);
  for(let i=0;i<2;i++){
   await assert.rejects(install(f.stateRoot,undefined,undefined,f.bundle),error=>(error as {code?:string;message?:string}).code==='BRIDGE_STATE_INVALID'&&
    /confirm that no 0\.3 command is running/i.test(String((error as Error).message))&&String((error as Error).message).includes(f.lock));
   assert.equal(inspectInstallLock(f.stateRoot).kind,'ambiguous');
   assert.deepEqual(lockTemps(f.stateRoot),[],'refusal creates no temporary root entries');
  }
  assert.equal(fs.existsSync(path.join(f.lock,'owner')),true);
  writer.proc.stdin.write('go\n');await writer.until('holding');
  assert.deepEqual(inspectInstallLock(f.stateRoot),{kind:'held',pid:String(writer.proc.pid)});
  await assert.rejects(install(f.stateRoot,undefined,undefined,f.bundle),{code:'PROFILE_BUSY'});
  writer.proc.stdin.write('done\n');await writer.until('released');assert.equal(await writer.exited,0);
  assert.equal((await install(f.stateRoot,undefined,undefined,f.bundle)).changed,false);
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});
test('install lock: no software path deletes abandoned ambiguous legacy state; manual removal is required',async()=>{
 const f=await stateRootFixture();try{
  const before=fs.readdirSync(f.stateRoot).sort();
  for(const plant of [
   ()=>{fs.mkdirSync(f.lock,{mode:0o700});},
   ()=>{fs.mkdirSync(f.lock,{mode:0o700});fs.writeFileSync(path.join(f.lock,'owner'),'',{mode:0o600});},
   ()=>{fs.mkdirSync(f.lock,{mode:0o700});fs.writeFileSync(path.join(f.lock,'owner'),'not-a-pid',{mode:0o600});},
  ]){
   // A real child exit after the old-style mkdir is the first case.
   plant();
   const inode=fs.statSync(f.lock).ino;
   for(const attempt of [
    ()=>install(f.stateRoot,undefined,undefined,f.bundle),
    ()=>withInstallLock(f.stateRoot,()=>assert.fail('ambiguous lock must not be entered')),
   ])await assert.rejects(attempt(),error=>(error as {code?:string;message?:string}).code==='BRIDGE_STATE_INVALID'&&
    /confirm that no 0\.3 command is running/i.test(String((error as Error).message))&&String((error as Error).message).includes(f.lock));
   assert.equal(fs.statSync(f.lock).ino,inode,'ambiguous lock inode is preserved');
   assert.deepEqual(lockTemps(f.stateRoot),[],'refusal creates no temporary root entries');
   fs.rmSync(f.lock,{recursive:true}); // Simulated operator action after checking old commands.
   assert.equal((await install(f.stateRoot,undefined,undefined,f.bundle)).changed,false);
  }
  // Numeric dead owners retain the separate, OS-locked ESRCH reclaim path.
  fs.mkdirSync(f.lock,{mode:0o700});fs.writeFileSync(path.join(f.lock,'owner'),'2147483647',{mode:0o600});
  assert.equal(fs.readFileSync(path.join(f.lock,'owner'),'utf8'),'2147483647');
  assert.equal((await install(f.stateRoot,undefined,undefined,f.bundle)).changed,false,'a dead numeric owner is reclaimed under the OS lock');
  assert.deepEqual(fs.readdirSync(f.stateRoot).sort().filter(name=>name!=='.locks'),before.filter(name=>name!=='.locks'));
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});
test('install lock: an async callback keeps the canonical lock until its promise settles',async()=>{
 const f=await stateRootFixture();try{
  let release!:()=>void;
  const pending=new Promise<void>(resolve=>{release=resolve;});
  let entered=false;
  const held=withInstallLock(f.stateRoot,async()=>{entered=true;await pending;});
  for(let attempt=0;attempt<100&&!entered;attempt++)await sleep(10);
  assert.equal(entered,true);
  assert.deepEqual(inspectInstallLock(f.stateRoot),{kind:'held',pid:String(process.pid)});
  assert.equal(fs.existsSync(f.lock),true,'canonical lock remains while the callback promise is pending');
  release();await held;
  assert.equal(fs.existsSync(f.lock),false);
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});
test('install lock: a live new-style holder is never reclaimed; release never deletes a lock that changed hands',async()=>{
 const f=await stateRootFixture();try{
  const holder=live(`const m=await import(${JSON.stringify(installModule)});
   await m.withInstallLock(process.argv[1],()=>{process.stdout.write('held\\n');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,2500);});`,f.stateRoot);
  await holder.until('held');
  assert.deepEqual(inspectInstallLock(f.stateRoot),{kind:'held',pid:String(holder.proc.pid)});
  await assert.rejects(install(f.stateRoot,undefined,undefined,f.bundle),{code:'PROFILE_BUSY'});
  await assert.rejects(withInstallLock(f.stateRoot,()=>assert.fail('must not run')),{code:'PROFILE_BUSY'});
  assert.equal(fs.readFileSync(path.join(f.lock,'owner'),'utf8'),String(holder.proc.pid));
  assert.equal(await holder.exited,0);assert.equal(fs.existsSync(f.lock),false);
  await withInstallLock(f.stateRoot,()=>{fs.rmSync(path.join(f.lock,'owner'));fs.writeFileSync(path.join(f.lock,'owner'),'2147483646',{mode:0o600});});
  assert.equal(fs.readFileSync(path.join(f.lock,'owner'),'utf8'),'2147483646');
  assert.equal((await install(f.stateRoot,undefined,undefined,f.bundle)).changed,false);
  assert.equal(fs.existsSync(f.lock),false);assert.deepEqual(lockTemps(f.stateRoot),[]);
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});
