import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {investigateHyattPublicPrices} from '../src/hyatt-public-search.js';
const root=fileURLToPath(new URL('../../../',import.meta.url)),base=['--source','hyatt','--profile','personal','--connection-source','hilton','--connection-profile','transport','--destination','Miami, FL, USA','--check-in','2026-11-23','--check-out','2026-11-26','--adults','2'];
const query={destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2};
test('Hyatt public developer wrapper validates opt-in and finite mode/query before any state access',async()=>{
 const previous=process.env.HOTEL_DEV_OBSERVATION;let touched=false;const sessions=new Proxy({},{get(){touched=true;throw Error('Unexpected state access');}}),options={sessions,hostFactory:async()=>{touched=true;throw Error('Unexpected host');}} as never;
 try{
  delete process.env.HOTEL_DEV_OBSERVATION;await assert.rejects(investigateHyattPublicPrices('hyatt','personal',query,{source:'hilton',profile:'transport'},options),{code:'HYATT_PUBLIC_DEVELOPMENT_ONLY'});
  process.env.HOTEL_DEV_OBSERVATION='1';
  for(const [source,q,transport] of [['marriott',query,'hilton'],['hyatt',{...query,adults:5},'hilton'],['hyatt',{...query,checkOut:query.checkIn},'hilton'],['hyatt',{...query,destination:'person@example.com'},'hilton'],['hyatt',query,'hyatt']] as const)await assert.rejects(investigateHyattPublicPrices(source,'personal',q,{source:transport,profile:'transport'},options),{code:'INVALID_HYATT_PUBLIC_INPUT'});
  for(const existingTabId of [0,-1,1.2,2147483648,'17',null])await assert.rejects(investigateHyattPublicPrices('hyatt','personal',query,{source:'hilton',profile:'transport'},{...options as object,existingTabId} as never),{code:'INVALID_HYATT_PUBLIC_INPUT'});
  await assert.rejects(investigateHyattPublicPrices('hyatt','personal',{...query,payment:'points'},{source:'hilton',profile:'transport'},{...options as object,existingTabId:17} as never),{code:'INVALID_HYATT_PUBLIC_INPUT'});
  assert.equal(touched,false);
 }finally{if(previous===undefined)delete process.env.HOTEL_DEV_OBSERVATION;else process.env.HOTEL_DEV_OBSERVATION=previous;}
});
test('Hyatt developer CLI rejects duplicates, arbitrary capabilities and invalid query/tab values before state access',()=>{
 for(const args of [[...base,'--url','https://www.hyatt.com/'],[...base,'--script','anything'],[...base,'--destination','other'],base.slice(0,-2),base.map((s,i)=>i===15?'2.0':s),base.map((s,i)=>i===13?'2026-11-23':s),base.map((s,i)=>i===9?'person@example.com':s),[...base,'--scan-limit','041'],...['0','-1','01','1.2','1e2','+17',' 17','2147483648',''].map(id=>[...base,'--tab-id',id])]){
  const result=spawnSync(process.execPath,['--import','tsx','scripts/hotel-observation/hyatt-public-prices.mts',...args],{cwd:root,encoding:'utf8',timeout:10000,env:{...process.env,HOTEL_DEV_OBSERVATION:'1'}});assert.ifError(result.error);assert.equal(result.status,1);assert.equal(result.stdout,'');assert.match(result.stderr,/^(INVALID_HYATT_PUBLIC_INPUT|HYATT_PUBLIC_FAILED):/);assert.doesNotMatch(result.stderr,/SETUP_REQUIRED|LOCAL_ACCESS|Keychain|password/);
 }
});
test('actual developer CLI uses the locked real wrapper in both finite modes and saves proof failures privately',async t=>{
 const directory=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'hyatt-public-cli-')));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));fs.symlinkSync(path.join(root,'node_modules'),path.join(directory,'node_modules'),'dir');const entry=path.join(directory,'cli.mjs');
 const wrapper=path.join(root,'packages/hotel-harness/src/hyatt-public-search.ts'),fixture=path.join(root,'packages/hotel-harness/test/fixtures/hyatt-public.ts'),host=path.join(root,'packages/browser-extension/src/hotel/host.ts');
 await build({entryPoints:[path.join(root,'scripts/hotel-observation/hyatt-public-prices.mts')],outfile:entry,bundle:true,platform:'node',format:'esm',packages:'external',logLevel:'silent',define:{'import.meta.url':JSON.stringify(new URL('../../../scripts/hotel-observation/hyatt-public-prices.mts',import.meta.url).href)},plugins:[{name:'synthetic-existing-transport',setup(builder){
  builder.onResolve({filter:/hyatt-public-search\.js$/},args=>args.importer.endsWith('.mts')?{path:'wrapper',namespace:'fixture'}:undefined);
  builder.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',resolveDir:root,contents:`
   import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
   import {investigateHyattPublicPrices as ordinary} from ${JSON.stringify(wrapper)};export {saveHyattPublicObservation} from ${JSON.stringify(wrapper)};
   import {hyattFixture,readyHyattResponse} from ${JSON.stringify(fixture)};import {HotelHostError} from ${JSON.stringify(host)};
   export async function investigateHyattPublicPrices(source,profile,query,selection,options){
    assert.equal(source,'hyatt');assert.equal(profile,'personal');assert.deepEqual(selection,{source:'hilton',profile:'transport'});const existing=process.env.SYNTHETIC_MODE==='existing';assert.deepEqual(options,{scanLimit:3,...(existing?{existingTabId:17}:{})});
    const f=hyattFixture({after(){}}),outcome=process.env.SYNTHETIC_OUTCOME;
    f.host.hyattPublicPrices=async request=>{f.events.push('public');assert.deepEqual(request,{source,profile,action:'search-hyatt-public-prices-v1',query,scanLimit:3,...(existing?{tabId:17}:{})});await assert.rejects(f.sessions.locked('hilton','transport',async()=>{}),{code:'PROFILE_BUSY'});
     if(outcome==='timeout')throw new HotelHostError('timeout');const result=readyHyattResponse(request);
     if(outcome==='stale')return {...result,inspection:existing?'owned-tab':'existing-tab'};
     if(outcome==='permission')return {...result,status:'permission-required',page:null,diagnostic:{stage:'initialize',reason:'permission-absent',elapsedMs:1,stageElapsedMs:1,settlingState:null,read:null}};
     if(outcome==='proof')return {...result,status:'query-unverified',diagnostic:{stage:'price-read',reason:'query-proof',elapsedMs:500,stageElapsedMs:2,settlingState:null,read:null},page:{...result.page,status:'query-unverified',properties:[],proof:{...result.page.proof,currency:'missing'},currencyLabel:null}};
     return result;
    };
    if(outcome==='missing')delete f.host.hyattPublicPrices;
    try{return await ordinary(source,profile,query,selection,{...options,sessions:f.sessions,hostFactory:f.hostFactory});}finally{assert.deepEqual(f.events,outcome==='missing'?['wait','close']:['wait','public','close']);assert.equal(fs.readFileSync(path.join(f.bridge,'account.json'),'utf8'),'not-an-account');assert.equal(fs.existsSync(f.sessions.directory('hyatt','personal')),false);}
   }`}));
 }}]});
 for(const mode of ['owned','existing'])for(const outcome of ['ready','proof','permission','timeout','missing','stale']){
  const tmp=path.join(directory,mode+'-'+outcome);fs.mkdirSync(tmp,{mode:0o700});const result=spawnSync(process.execPath,[entry,...base,'--scan-limit','3',...(mode==='existing'?['--tab-id','17']:[])],{cwd:root,encoding:'utf8',timeout:10000,env:{...process.env,TMPDIR:tmp,HOTEL_DEV_OBSERVATION:'1',SYNTHETIC_MODE:mode,SYNTHETIC_OUTCOME:outcome}});assert.ifError(result.error);assert.equal(result.status,outcome==='ready'?0:1,result.stdout+result.stderr);
  if(['timeout','missing','stale'].includes(outcome)){assert.equal(result.stdout,'');assert.match(result.stderr,new RegExp({timeout:'HOTEL_SEARCH_TIMEOUT',missing:'HOTEL_BROWSER_UPDATE_REQUIRED',stale:'UNEXPECTED_RESPONSE'}[outcome]!));continue;}
  const file=result.stdout.match(/Sanitized observation: (.+)\n/)?.[1];assert.ok(file,result.stdout+result.stderr);const saved=JSON.parse(fs.readFileSync(file,'utf8'));assert.equal(fs.statSync(file).mode&0o077,0);assert.equal(fs.statSync(path.dirname(file)).mode&0o077,0);assert.equal(saved.inspection,mode==='owned'?'owned-tab':'existing-tab');assert.equal(Object.hasOwn(saved,'tabId'),false);assert.deepEqual(saved.query,query);assert.match(result.stdout,/Account identity, rate audience, stay totals, taxes, fees, room types and cancellation remain unverified/);
  if(outcome==='ready'){assert.match(result.stdout,/USD 179.00 per room\/night; unit proof card/);assert.doesNotMatch(result.stdout,/, from|USD 537/);}else{assert.match(result.stdout,/No requested prices are claimed/);assert.equal(saved.page?.properties.length??0,0);if(outcome==='proof')assert.match(result.stdout,/currency missing/);}
 }
});
