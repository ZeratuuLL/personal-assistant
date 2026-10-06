import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {investigateHyattNativeSearch} from '../src/hyatt-native-search.js';
const root=fileURLToPath(new URL('../../../',import.meta.url));
const base=['--source','hyatt','--profile','synthetic','--destination','Miami, FL, USA','--connection-source','hilton','--connection-profile','fixture','--tab-id','17'];
test('Hyatt native CLI rejects malformed, duplicated and unsupported inputs before device access',()=>{
 for(const args of [base.filter((_,i)=>i!==10&&i!==11),base.map((arg,i)=>i===1?'marriott':arg),[...base,'--destination','duplicate'],[...base,'--url','https://www.hyatt.com/'],...['0','-1','01','1.2','1e2','+17',' 17','2147483648',''].map(id=>base.map((arg,i)=>i===11?id:arg)),base.map((arg,i)=>i===5?'person@example.com':arg)]){
  const r=spawnSync(process.execPath,['--import','tsx','scripts/hotel-observation/hyatt-native-search.mts',...args],{cwd:root,encoding:'utf8',timeout:10000,env:{...process.env,HOTEL_DEV_OBSERVATION:'1'}});assert.ifError(r.error);assert.equal(r.status,1);assert.equal(r.stdout,'');assert.match(r.stderr,/^(INVALID_SEARCH|HYATT_NATIVE_FAILED):/);assert.doesNotMatch(r.stderr,/SETUP_REQUIRED|LOCAL_ACCESS|Keychain|password/);
 }
});
test('Hyatt wrapper validates opt-in, source and tab mode before any session or host use',async()=>{
 const previous=process.env.HOTEL_DEV_OBSERVATION;let touched=false;const sessions=new Proxy({},{get(){touched=true;throw Error('unexpected session use');}}),hostFactory=async()=>{touched=true;throw Error('unexpected host use');};
 try{delete process.env.HOTEL_DEV_OBSERVATION;await assert.rejects(investigateHyattNativeSearch('hyatt','synthetic','Miami',{source:'hilton',profile:'fixture'},{existingTabId:17,sessions,hostFactory} as never),error=>error instanceof Error&&'code' in error&&error.code==='INVALID_SEARCH');
  process.env.HOTEL_DEV_OBSERVATION='1';for(const [source,id,destination] of [['marriott',17,'Miami'],['hyatt',0,'Miami'],['hyatt',undefined,'Miami'],['hyatt','17','Miami'],['hyatt',17,'person@example.com']] as const)await assert.rejects(investigateHyattNativeSearch(source,'synthetic',destination,{source:'hilton',profile:'fixture'},{existingTabId:id,sessions,hostFactory} as never),error=>error instanceof Error&&'code' in error&&error.code==='INVALID_SEARCH');assert.equal(touched,false);
 }finally{if(previous===undefined)delete process.env.HOTEL_DEV_OBSERVATION;else process.env.HOTEL_DEV_OBSERVATION=previous;}
});
test('ordinary Hyatt CLI and real locked wrapper preserve contract, choices, diagnostic and retained-form outcomes',async t=>{
 const directory=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'hyatt-native-cli-')));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));fs.symlinkSync(path.join(root,'node_modules'),path.join(directory,'node_modules'),'dir');const entry=path.join(directory,'cli.mjs');
 const wrapper=fileURLToPath(new URL('../src/hyatt-native-search.ts',import.meta.url)),session=fileURLToPath(new URL('../src/session.ts',import.meta.url)),connection=fileURLToPath(new URL('../src/browser-connection.ts',import.meta.url)),protocol=fileURLToPath(new URL('../../browser-extension/src/hotel/hyatt-native-search-protocol.ts',import.meta.url)),url=fileURLToPath(new URL('../../browser-extension/src/hotel/hyatt-native-search-url.ts',import.meta.url));
 await build({entryPoints:[path.join(root,'scripts/hotel-observation/hyatt-native-search.mts')],outfile:entry,bundle:true,platform:'node',format:'esm',packages:'external',define:{'import.meta.url':JSON.stringify(new URL('../../../scripts/hotel-observation/hyatt-native-search.mts',import.meta.url).href)},plugins:[{name:'synthetic-private-connection',setup(builder){
  builder.onResolve({filter:/hyatt-native-search\.js$/},args=>args.importer.endsWith('.mts')?{path:'wrapper',namespace:'fixture'}:undefined);
  builder.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',resolveDir:root,contents:`
   import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';
   import {investigateHyattNativeSearch as ordinary} from ${JSON.stringify(wrapper)};import {Sessions} from ${JSON.stringify(session)};import {setupHotelBrowser} from ${JSON.stringify(connection)};import {emptyHyattNativeSearch} from ${JSON.stringify(protocol)};import {projectHyattUrl} from ${JSON.stringify(url)};
   export async function investigateHyattNativeSearch(source,profile,destination,selection,options){
    assert.equal(source,'hyatt');assert.equal(profile,'synthetic');assert.equal(destination,'Miami, FL, USA');assert.deepEqual(selection,{source:'hilton',profile:'fixture'});assert.deepEqual(options,{existingTabId:17});
    const sessions=new Sessions(path.join(os.tmpdir(),'sessions')),bundle=path.join(os.tmpdir(),'bundle');fs.mkdirSync(bundle,{mode:0o700});
    const files={'manifest.json':JSON.stringify({manifest_version:3,name:'Personal Assistant — Hotels',version:'0.0.1',permissions:['tabs'],host_permissions:['https://www.hilton.com/*']}),'worker.js':'// synthetic','reload.html':'<script src="reload.js"></script>','reload.js':'// synthetic','connect.html':'<script src="connect.js"></script>','connect.js':'// synthetic','sites.html':'<script src="sites.js"></script>','sites.js':'// synthetic','bridge-wakeup.html':'<script src="bridge-wakeup.js"></script>','bridge-wakeup.js':'// synthetic wakeup page','bridge-wakeup-worker.js':'// synthetic wakeup worker'};for(const [name,contents] of Object.entries(files))fs.writeFileSync(path.join(bundle,name),contents,{mode:0o600});await setupHotelBrowser('hilton','fixture',{sessions,bundleDirectory:bundle});
    const events=[],forbidden=async()=>{throw Error('Unexpected other provider/account/price/credential action');};
    const host={run:forbidden,search:forbidden,recover:forbidden,discover:forbidden,observe:forbidden,cacheAssets:forbidden,marriottDestination:forbidden,marriottNativeSearch:forbidden,marriottPublicPrices:forbidden,wait:async()=>events.push('wait'),close:async()=>events.push('close'),hyattNativeSearch:async request=>{
     events.push('native');assert.deepEqual(request,{source,profile,destination,action:'dev-hyatt-native-search-v1',tabId:17});let result=emptyHyattNativeSearch(request,'permission-required','permission','permission-absent',12);
     if(process.env.SYNTHETIC_OUTCOME==='settling')return {...result,outcome:'timeout',phase:'settling',diagnostic:{stage:'settling',reason:'deadline',elapsedMs:12000,settlingState:'document-loading'}};
     if(process.env.SYNTHETIC_OUTCOME==='choices')return {...result,outcome:'selection-unverified',phase:'selection',diagnostic:{stage:'selection',reason:'choices-unmatched',elapsedMs:10000,settlingState:null},choices:['Miami Beach, FL, USA']};
     if(process.env.SYNTHETIC_OUTCOME==='contract'||process.env.SYNTHETIC_OUTCOME==='retained')return {...result,outcome:process.env.SYNTHETIC_OUTCOME==='retained'?'retained-form':'native-contract',phase:'completed',diagnostic:null,selection:{provenance:'typed-text',selectedLabel:null},submission:'unconfirmed',navigation:process.env.SYNTHETIC_OUTCOME==='retained'?'retained-form':'observed',contract:projectHyattUrl(process.env.SYNTHETIC_OUTCOME==='contract'?'https://www.hyatt.com/search/hotels/en-US/Miami,%20FL,%20USA':'https://www.hyatt.com/loyalty/en-US',destination),evidence:{readyState:'complete',controls:[{tag:'button',type:null,name:null,id:null,role:null,testId:null,label:'Check-in Date September 16, 2026',relevance:'search'}],links:[],scripts:[],config:{nextData:false,nextRoot:false,envKeys:[]}}};
     return result;
    }};
    if(process.env.SYNTHETIC_OUTCOME==='missing')delete host.hyattNativeSearch;
    const before=fs.readFileSync(path.join(sessions.directory('hilton','fixture'),'.harness-profile.json'),'utf8');try{return await ordinary(source,profile,destination,selection,{...options,sessions,hostFactory:async()=>host});}finally{assert.deepEqual(events,process.env.SYNTHETIC_OUTCOME==='missing'?['wait','close']:['wait','native','close']);assert.equal(fs.readFileSync(path.join(sessions.directory('hilton','fixture'),'.harness-profile.json'),'utf8'),before);assert.equal(fs.existsSync(path.join(sessions.directory('hilton','fixture'),'.hotel-browser-bridge','account.json')),false);}
   }` }));
 }}]});
 for(const outcome of ['contract','retained','choices','permission','settling','missing']){
  const tmp=path.join(directory,outcome);fs.mkdirSync(tmp,{mode:0o700});const r=spawnSync(process.execPath,[entry,...base],{cwd:root,encoding:'utf8',timeout:10000,env:{...process.env,TMPDIR:tmp,HOTEL_DEV_OBSERVATION:'1',SYNTHETIC_OUTCOME:outcome}});assert.ifError(r.error);assert.equal(r.status,outcome==='contract'?0:1,r.stderr);
  if(outcome==='missing'){assert.equal(r.stdout,'');assert.match(r.stderr,/HOTEL_BROWSER_UPDATE_REQUIRED/);continue;}
  assert.match(r.stdout,/Sanitized observation:/,r.stderr);const file=r.stdout.match(/Sanitized observation: (.+)\n/)![1]!;const observed=JSON.parse(fs.readFileSync(file,'utf8'));assert.equal(observed.inspection,'existing-tab');assert.equal(observed.source,'hyatt');assert.equal(Object.hasOwn(observed,'tabId'),false);assert.equal(fs.statSync(file).mode&0o077,0);
  assert.match(r.stdout,/Requested dates, occupancy, account identity and prices are unverified/);
  if(outcome==='contract'||outcome==='retained'){assert.match(r.stdout,/Selection: typed-text; submission: unconfirmed/);assert.ok(r.stdout.includes('Observed public path: '+(outcome==='contract'?'/search/hotels/en-US/Miami,%20FL,%20USA':'/loyalty/en-US')));assert.equal(observed.contract.pathname,outcome==='contract'?'/search/hotels/en-US/Miami,%20FL,%20USA':'/loyalty/en-US');assert.match(r.stdout,/Public control: Check-in Date/);assert.equal(observed.selection.selectedLabel,null);}
  if(outcome==='settling'){assert.match(r.stderr,/reason: deadline/);assert.match(r.stderr,/Last settling observation: document-loading/);assert.equal(observed.diagnostic.settlingState,'document-loading');}if(outcome==='permission')assert.doesNotMatch(r.stderr,/Last settling observation/);
  if(outcome==='choices')assert.match(r.stdout,/Offered public choice: Miami Beach/);if(outcome==='permission')assert.match(r.stderr,/Native stage: permission; reason: permission-absent; elapsed: 12 ms/);
 }
});
