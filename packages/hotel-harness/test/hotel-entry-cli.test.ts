import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {build} from 'esbuild';
const root=fileURLToPath(new URL('../../../',import.meta.url));
const base=['--source','hyatt','--profile','unused','--connection-source','hilton','--connection-profile','unused'];
test('developer comparison CLI rejects invalid combinations before device access',()=>{
 for(const args of [
  ['--source','marriott',...base.slice(2),'--active-tab-check'],
  [...base,'--active-tab-check','--active-tab-check'],
  [...base,'--profile','duplicate'],
  ['--source','hyatt','--active-tab-check'],
  [...base,'--active-tab-check=false'],
  [...base,'--active-tab-check','--url','https://example.com/'],
 ]){
  const result=spawnSync(process.execPath,['--import','tsx','scripts/hotel-observation/entry.mts',...args],{cwd:root,encoding:'utf8',timeout:10000,env:{...process.env,HOTEL_DEV_OBSERVATION:'1'}});
  assert.ifError(result.error);assert.equal(result.status,1);assert.equal(result.stdout,'');
  assert.match(result.stderr,/^(INVALID_SEARCH|HOTEL_DISCOVERY_FAILED):/);
  assert.doesNotMatch(result.stderr,/LOCAL_ACCESS|SETUP_REQUIRED|Keychain|password/);
 }
});

const marriott=['--source','marriott',...base.slice(2)];
test('developer existing-tab CLI rejects malformed and incompatible inputs before device access',()=>{
 const badIds=['0','-1','1.2','1e2','01','+1',' 1','1 ','2147483648','99999999999','NaN','Infinity',''];
 const cases=[...['marriott','hyatt'].flatMap(source=>badIds.map(tabId=>['--source',source,...base.slice(2),'--tab-id',tabId])),
  ['--source','ihg',...base.slice(2),'--tab-id','17'],
  [...base,'--tab-id','17','--tab-id','18'],
  [...base,'--tab-id','17','--active-tab-check'],
  [...marriott,'--tab-id','17','--tab-id','18'],
  [...marriott,'--tab-id','17','--active-tab-check'],
  ['--source','marriott','--tab-id','17'],
  [...marriott,'--tab-id'],
  [...marriott,'--tab-id','17','--url','https://example.com/'],
 ];
 for(const args of cases){
  const result=spawnSync(process.execPath,['--import','tsx','scripts/hotel-observation/entry.mts',...args],{cwd:root,encoding:'utf8',timeout:10000,env:{...process.env,HOTEL_DEV_OBSERVATION:'1'}});
  assert.ifError(result.error);assert.equal(result.status,1,args.join(' '));assert.equal(result.stdout,'');
  assert.match(result.stderr,/^(INVALID_SEARCH|HOTEL_DISCOVERY_FAILED):/);
  assert.doesNotMatch(result.stderr,/LOCAL_ACCESS|SETUP_REQUIRED|Keychain|password/);
 }
});
test('existing-tab wrapper validates bad mode options before session or host access',async()=>{
 const {discoverHotelEntry}=await import('../src/hotel-discovery.js');
 const previous=process.env.HOTEL_DEV_OBSERVATION;process.env.HOTEL_DEV_OBSERVATION='1';
 try{
  let accessed=false;
  const sessions=new Proxy({}, {get(){accessed=true;throw new Error('unexpected session access');}});
  const hostFactory=async()=>{accessed=true;throw new Error('unexpected host access');};
  for(const source of ['marriott','hyatt'])for(const existingTabId of [0,-1,1.5,2147483648,NaN,Infinity,'17',null]){
   await assert.rejects(discoverHotelEntry(source,'fixture',{source:'hilton',profile:'fixture'},{existingTabId,sessions,hostFactory} as never),error=>error instanceof Error&&'code' in error&&error.code==='INVALID_SEARCH');
  }
  for(const [source,options] of [['ihg',{existingTabId:17}],['marriott',{existingTabId:17,activeTabCheck:true}],['hyatt',{existingTabId:17,activeTabCheck:true}]] as const){
   await assert.rejects(discoverHotelEntry(source,'fixture',{source:'hilton',profile:'fixture'},{...options,sessions,hostFactory} as never),error=>error instanceof Error&&'code' in error&&error.code==='INVALID_SEARCH');
  }
  assert.equal(accessed,false);
 }finally{if(previous===undefined)delete process.env.HOTEL_DEV_OBSERVATION;else process.env.HOTEL_DEV_OBSERVATION=previous;}
});

// Bundle the ordinary CLI against the real wrapper, with a synthetic private
// connection and injected host. This exercises accepted parsing without device I/O.
test('existing-tab CLI accepts Hyatt and Marriott through the ordinary wrapper fixture',async t=>{
 const directory=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'hotel-entry-cli-')));
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const entry=path.join(directory,'entry.mjs');
 fs.symlinkSync(path.join(root,'node_modules'),path.join(directory,'node_modules'),'dir');
 const wrapper=fileURLToPath(new URL('../src/hotel-discovery.ts',import.meta.url));
 const session=fileURLToPath(new URL('../src/session.ts',import.meta.url));
 const connection=fileURLToPath(new URL('../src/browser-connection.ts',import.meta.url));
 const flow=fileURLToPath(new URL('../../browser-extension/src/hotel/discovery-flow.ts',import.meta.url));
 await build({entryPoints:[path.join(root,'scripts/hotel-observation/entry.mts')],outfile:entry,define:{'import.meta.url':JSON.stringify(new URL('../../../scripts/hotel-observation/entry.mts',import.meta.url).href)},bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'synthetic-entry-wrapper',setup(builder){
  builder.onResolve({filter:/hotel-discovery\.js$/},args=>args.importer.endsWith('entry.mts')?{path:'wrapper',namespace:'fixture'}:undefined);
  builder.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',resolveDir:root,contents:`
   import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';
   import {discoverHotelEntry as ordinary} from ${JSON.stringify(wrapper)};
   import {Sessions} from ${JSON.stringify(session)};
   import {setupHotelBrowser} from ${JSON.stringify(connection)};
   import {emptyDiscovery} from ${JSON.stringify(flow)};
   export async function discoverHotelEntry(source,profile,selection,options){
    assert.deepEqual(selection,{source:'hilton',profile:'unused'});assert.equal(profile,'unused');assert.equal(options.existingTabId,17);assert.equal(options.activeTabCheck,undefined);
    const sessions=new Sessions(path.join(os.tmpdir(),'sessions')),bundle=path.join(os.tmpdir(),'bundle');fs.mkdirSync(bundle,{mode:0o700});
    const files={'manifest.json':JSON.stringify({manifest_version:3,name:'Personal Assistant — Hotels',version:'0.0.1',permissions:['tabs'],host_permissions:['https://www.hilton.com/*']}),'worker.js':'// synthetic worker','reload.html':'<script src="reload.js"></script>','reload.js':'// synthetic reload','connect.html':'<script src="connect.js"></script>','connect.js':'// synthetic confirmation','sites.html':'<script src="sites.js"></script>','sites.js':'// synthetic sites','bridge-wakeup.html':'<script src="bridge-wakeup.js"></script>','bridge-wakeup.js':'// synthetic wakeup page','bridge-wakeup-worker.js':'// synthetic wakeup worker'};
    for(const [name,contents] of Object.entries(files))fs.writeFileSync(path.join(bundle,name),contents,{mode:0o600});
    await setupHotelBrowser('hilton','unused',{sessions,bundleDirectory:bundle});
    const forbidden=async()=>{throw Error('Unexpected account, credential or price action');};
    const host={run:forbidden,search:forbidden,recover:forbidden,observe:forbidden,cacheAssets:forbidden,marriottDestination:forbidden,marriottNativeSearch:forbidden,marriottPublicPrices:forbidden,wait:async()=>{},close:async()=>{},discover:async request=>{assert.deepEqual(request,{source,profile,action:'dev-discover-hotel-entry-v2',step:'existing-entry',tabId:17});return emptyDiscovery(request,'permission-required');}};
    return ordinary(source,profile,selection,{...options,sessions,hostFactory:async()=>host});
   }` }));
 }}]});
 for(const source of ['marriott','hyatt']){
  const childDirectory=path.join(directory,source);fs.mkdirSync(childDirectory,{mode:0o700});
  const result=spawnSync(process.execPath,[entry,'--source',source,...base.slice(2),'--tab-id','17'],{cwd:root,encoding:'utf8',timeout:10000,env:{...process.env,HOTEL_DEV_OBSERVATION:'1',TMPDIR:childDirectory}});
  assert.ifError(result.error);assert.equal(result.status,1,result.stderr);
  assert.match(result.stdout,new RegExp('Hotel entry discovery: '+source+' permission-required at initialization'),result.stderr);
  assert.match(result.stdout,new RegExp('selected existing '+(source==='hyatt'?'Hyatt':'Marriott')+' document'));
  const file=result.stdout.match(/Sanitized observation: (.+)\n/)?.[1];assert.ok(file);const observation=JSON.parse(fs.readFileSync(file,'utf8'));
  assert.equal(observation.source,source);assert.equal(observation.inspection,'existing-tab');assert.equal(Object.hasOwn(observation,'tabId'),false);
  assert.match(result.stderr,/Allow (www\.marriott\.com|www\.hyatt\.com)/);assert.doesNotMatch(result.stderr,/INVALID_SEARCH|HOTEL_DISCOVERY_FAILED/);
 }
});
