import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {investigateMarriottDirectResults} from '../src/marriott-direct-results.js';
const root=fileURLToPath(new URL('../../../',import.meta.url)),base=['--source','marriott','--profile','synthetic','--connection-source','hilton','--connection-profile','transport','--destination','Miami, FL, USA','--check-in','2026-11-23','--check-out','2026-11-26','--adults','2'];
const query={destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2};
test('direct wrapper validates developer opt-in and finite inputs before any session/host use',async()=>{
 const previous=process.env.HOTEL_DEV_OBSERVATION;let touched=false;const sessions=new Proxy({},{get(){touched=true;throw Error('Unexpected device access');}}),options={sessions,hostFactory:async()=>{touched=true;throw Error('Unexpected host');}} as never;
 try{
  delete process.env.HOTEL_DEV_OBSERVATION;await assert.rejects(investigateMarriottDirectResults('marriott','synthetic',query,{source:'hilton',profile:'transport'},options),e=>e instanceof Error&&'code' in e&&e.code==='MARRIOTT_DIRECT_RESULTS_DEVELOPMENT_ONLY');
  process.env.HOTEL_DEV_OBSERVATION='1';
  for(const [source,q,transport] of [['hyatt',query,'hilton'],['marriott',{...query,adults:5},'hilton'],['marriott',{...query,checkOut:query.checkIn},'hilton'],['marriott',{...query,destination:'person@example.com'},'hilton'],['marriott',query,'marriott']] as const)await assert.rejects(investigateMarriottDirectResults(source,'synthetic',q,{source:transport,profile:'transport'},options),e=>e instanceof Error&&'code' in e&&e.code==='INVALID_MARRIOTT_DIRECT_RESULTS_INPUT');
  assert.equal(touched,false);
 }finally{if(previous===undefined)delete process.env.HOTEL_DEV_OBSERVATION;else process.env.HOTEL_DEV_OBSERVATION=previous;}
});
test('documented direct CLI rejects arbitrary capabilities, duplicates and invalid exact inputs before device use',()=>{
 for(const args of [[...base,'--url','https://www.marriott.com/'],[...base,'--tab-id','17'],[...base,'--destination','other'],base.slice(0,-2),base.map((s,i)=>i===15?'2.0':s),base.map((s,i)=>i===13?'2026-11-23':s),base.map((s,i)=>i===9?'person@example.com':s),[...base,'--scan-limit','041']]){
  const result=spawnSync(process.execPath,['--import','tsx','scripts/hotel-observation/marriott-direct-results.mts',...args],{cwd:root,encoding:'utf8',timeout:10000,env:{...process.env,HOTEL_DEV_OBSERVATION:'1'}});assert.ifError(result.error);assert.equal(result.status,1);assert.equal(result.stdout,'');assert.match(result.stderr,/^(INVALID_MARRIOTT_DIRECT_RESULTS_INPUT|MARRIOTT_DIRECT_RESULTS_FAILED):/);assert.doesNotMatch(result.stderr,/SETUP_REQUIRED|Keychain|password|LOCAL_ACCESS/);
 }
});
test('actual direct developer CLI and locked wrapper preserve finite provenance, query proof, timeout and cleanup',async t=>{
 const directory=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'marriott-direct-cli-')));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));fs.symlinkSync(path.join(root,'node_modules'),path.join(directory,'node_modules'),'dir');const entry=path.join(directory,'cli.mjs');
 const wrapper=path.join(root,'packages/hotel-harness/src/marriott-direct-results.ts'),session=path.join(root,'packages/hotel-harness/src/session.ts'),install=path.join(root,'packages/browser-extension/src/install.ts'),protocol=path.join(root,'packages/browser-extension/src/hotel/marriott-public-price-protocol.ts'),hostModule=path.join(root,'packages/browser-extension/src/hotel/host.ts');
 await build({entryPoints:[path.join(root,'scripts/hotel-observation/marriott-direct-results.mts')],outfile:entry,bundle:true,platform:'node',format:'esm',packages:'external',define:{'import.meta.url':JSON.stringify(new URL('../../../scripts/hotel-observation/marriott-direct-results.mts',import.meta.url).href)},plugins:[{name:'synthetic-local-transport',setup(builder){
  builder.onResolve({filter:/marriott-direct-results\.js$/},args=>args.importer.endsWith('.mts')?{path:'real-wrapper',namespace:'fixture'}:undefined);
  builder.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',resolveDir:root,contents:`
   import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';import {generateKeyPairSync} from 'node:crypto';
   import {investigateMarriottDirectResults as ordinary} from ${JSON.stringify(wrapper)};import {Sessions} from ${JSON.stringify(session)};import {extensionId} from ${JSON.stringify(install)};import {emptyMarriottPublicPrices} from ${JSON.stringify(protocol)};import {HotelHostError} from ${JSON.stringify(hostModule)};
   export async function investigateMarriottDirectResults(source,profile,query,selection,options){
    assert.equal(source,'marriott');assert.equal(profile,'synthetic');assert.deepEqual(selection,{source:'hilton',profile:'transport'});assert.deepEqual(options,{scanLimit:3});
    const sessions=new Sessions(path.join(os.tmpdir(),'profiles')),directory=sessions.ensure('hilton','transport'),bridge=path.join(directory,'.hotel-browser-bridge');fs.mkdirSync(bridge,{mode:0o700});fs.mkdirSync(path.join(directory,'.hotel-browser-chrome'),{mode:0o700});fs.mkdirSync(path.join(bridge,'extension'),{mode:0o700});
    const publicKey=generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'}).toString('base64'),connection={version:2,token:'a'.repeat(64),port:23456,publicKey,extensionId:extensionId(publicKey),extensionDirectory:'extension'};fs.writeFileSync(path.join(bridge,'connection.json'),JSON.stringify(connection),{mode:0o600});fs.writeFileSync(path.join(bridge,'hotel.json'),JSON.stringify({version:1,source:'hilton',profile:'transport',browserSubdir:'.hotel-browser-chrome'}),{mode:0o600});fs.writeFileSync(path.join(bridge,'account.json'),'not-an-account',{mode:0o600});
    const events=[],host={wait:async()=>events.push('wait'),close:async()=>events.push('close'),marriottPublicPrices:async request=>{
     events.push('public');assert.deepEqual(request,{source,profile,action:'search-public-prices-direct-v1',query,scanLimit:3});await assert.rejects(sessions.locked('hilton','transport',async()=>{}),e=>e.code==='PROFILE_BUSY');
     const outcome=process.env.SYNTHETIC_OUTCOME;if(outcome==='timeout')throw new HotelHostError('timeout');if(outcome==='stale')return emptyMarriottPublicPrices({...request,action:'search-public-prices-v1'},'permission-required');
     if(outcome==='permission')return {...emptyMarriottPublicPrices(request,'permission-required'),diagnostic:{stage:'initialize',elapsedMs:1,stageElapsedMs:1}};
     const ready=outcome==='ready',page={status:ready?'ready':'query-unverified',destinationProof:ready?'verified':'mismatch',properties:ready?[{name:'JW Marriott Miami',amount:401,reference:'https://www.marriott.com/search/availabilityCalendar.mi'}]:[],failures:[],candidateCount:ready?1:0,propertyCount:ready?1:0,truncated:false,observedAt:Date.now()};
     return {...emptyMarriottPublicPrices(request,page.status),page,diagnostic:ready?null:{stage:'price-read',elapsedMs:500,stageElapsedMs:1}};
    }};
    try{return await ordinary(source,profile,query,selection,{...options,sessions,hostFactory:async c=>{assert.deepEqual(c,connection);return host;}});}finally{assert.deepEqual(events,['wait','public','close']);assert.equal(fs.readFileSync(path.join(bridge,'account.json'),'utf8'),'not-an-account');assert.equal(fs.existsSync(sessions.directory('marriott','synthetic')),false);}
   }`}));
 }}]});
 for(const outcome of ['ready','proof','permission','timeout','stale']){
  const tmp=path.join(directory,outcome);fs.mkdirSync(tmp,{mode:0o700});const result=spawnSync(process.execPath,[entry,...base,'--scan-limit','3'],{cwd:root,encoding:'utf8',timeout:10000,env:{...process.env,TMPDIR:tmp,HOTEL_DEV_OBSERVATION:'1',SYNTHETIC_OUTCOME:outcome}});assert.ifError(result.error);assert.equal(result.status,outcome==='ready'?0:1,result.stderr);
  assert.doesNotMatch(result.stdout+result.stderr,/Login was|saved state|Browser state was preserved|password/);
  if(outcome==='timeout'||outcome==='stale'){assert.equal(result.stdout,'');assert.match(result.stderr,new RegExp(outcome==='timeout'?'HOTEL_SEARCH_TIMEOUT':'UNEXPECTED_RESPONSE'));continue;}
  const file=result.stdout.match(/Sanitized observation: (.+)\n/)?.[1];assert.ok(file,result.stdout+result.stderr);const observation=JSON.parse(fs.readFileSync(file,'utf8'));assert.equal(fs.statSync(file).mode&0o077,0);assert.equal(observation.kind,'marriott-public-prices-direct-v1');assert.equal(observation.resolvedDestination,null);assert.deepEqual(observation.query,query);assert.doesNotMatch(JSON.stringify(observation),/fieldValue|acceptedDestination|accountContext/);
  assert.match(result.stdout,/Developer experiment only; ordinary search acceptance/);
  if(outcome==='ready'){assert.match(result.stdout,/USD 401.00 per room\/night, from/);assert.match(result.stdout,/Rendered destination proof: verified/);assert.equal(observation.page.properties.length,1);}else{assert.match(result.stdout,/No requested prices are claimed/);assert.equal(observation.page?.properties.length??0,0);if(outcome==='proof')assert.match(result.stdout,/Rendered destination proof: mismatch/);}
 }
});
