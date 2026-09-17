import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {build} from 'esbuild';
import {emptyMarriottNativeSearch,validMarriottNativeSearchResult,marriottNativeSearchAction} from '../../browser-extension/src/hotel/marriott-native-search-protocol.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
const command=['--import','tsx','scripts/hotel-observation/marriott-native-search.mts'];
const flags=['--source','marriott','--profile','synthetic','--connection-source','hilton','--connection-profile','synthetic','--destination','Miami','--option-label','MiamiFL, USA'];
test('fixed CLI rejects missing developer opt-in before connection access with actionable guidance',()=>{
 const env={...process.env};delete env.HOTEL_DEV_OBSERVATION;
 const result=spawnSync(process.execPath,[...command,...flags],{env,encoding:'utf8'});
 assert.equal(result.status,1);assert.equal(result.stdout,'');assert.match(result.stderr,/MARRIOTT_NATIVE_SEARCH_DEVELOPMENT_ONLY:.*HOTEL_DEV_OBSERVATION=1/);assert.doesNotMatch(result.stderr,/check-in|Chrome is installed/);
});
test('fixed CLI rejects duplicate flags and unsafe label without echoing caller data',()=>{
 for(const args of [[...flags,'--destination','Orlando'],[...flags.slice(0,-1),'person@example.com'],flags.slice(0,-2)]){
  const result=spawnSync(process.execPath,[...command,...args],{env:{...process.env,HOTEL_DEV_OBSERVATION:'1'},encoding:'utf8'});
  assert.equal(result.status,1);assert.equal(result.stdout,'');assert.match(result.stderr,/INVALID_MARRIOTT_NATIVE_SEARCH_INPUT:.*--destination PLACE/);assert.doesNotMatch(result.stderr,/person@example.com|check-in/);
 }
});

test('r4 actual bundled CLI describes sanitized same-page context while retaining failed-search exit status',async()=>{
 const request={source:'marriott' as const,profile:'synthetic',action:marriottNativeSearchAction,destination:'Miami',optionLabel:'MiamiFL, USA'} as const;
 const result={...emptyMarriottNativeSearch(request,'site-changed','selection',{stage:'input-readiness' as const,reason:'input-missing' as const}),failureContext:{status:'captured' as const,page:{state:'ready' as const,evidence:{readyState:'complete' as const,controls:[],links:[],scripts:[],config:{nextData:false,nextRoot:false,envKeys:[]},layout:{totalElements:48,nativeControls:3,visibleNativeControls:2,authExcludedControls:1,openShadowHosts:0,frames:0},pageText:[{kind:'heading' as const,text:'Destination search unavailable'}]}}}};
 assert.ok(validMarriottNativeSearchResult(result));const directory=fs.mkdtempSync(path.join(os.tmpdir(),'marriott-readiness-cli-'));let observation:string|undefined;
 try{
  // Bundle the real fixed CLI and replace only its already-tested wrapper with
  // a validated synthetic response. This is CLI delivery regression, not live
  // provider acceptance, and never reads an installed connection or profile.
  const bundle=await build({entryPoints:['scripts/hotel-observation/marriott-native-search.mts'],bundle:true,write:false,format:'esm',platform:'node',target:'node22',logLevel:'silent',plugins:[{name:'native-wrapper-response',setup(builder){builder.onResolve({filter:/\/marriott-native-search\.js$/},()=>({path:'native-wrapper',namespace:'synthetic'}));builder.onLoad({filter:/.*/,namespace:'synthetic'},()=>({contents:'export async function submitMarriottNativeSearch(){return '+JSON.stringify(result)+'}',loader:'js'}));}}]});
  const file=path.join(directory,'cli.mjs');fs.writeFileSync(file,bundle.outputFiles[0]!.text,{mode:0o600});const outcome=spawnSync(process.execPath,[file,...flags],{env:{...process.env,HOTEL_DEV_OBSERVATION:'1'},encoding:'utf8'});
  assert.equal(outcome.status,1);assert.equal(outcome.stderr,'');assert.match(outcome.stdout,/site-changed at selection/);assert.match(outcome.stdout,/selection unverified; submission not-attempted; navigation not-observed/);assert.match(outcome.stdout,/Same-page readiness context: captured\. Original failure preserved\./);assert.match(outcome.stdout,/Public controls: 0; elements: 48; frames: 0/);assert.match(outcome.stdout,/Counts do not establish.*cause/);assert.match(outcome.stdout,/Public heading: Destination search unavailable/);
  observation=outcome.stdout.match(/Sanitized observation: ([^\n]+)/)?.[1];assert.ok(observation);assert.equal(path.dirname(observation),path.join(os.tmpdir(),'hotel-dev-observations'));assert.deepEqual(JSON.parse(fs.readFileSync(observation,'utf8')),result);
 }finally{if(observation)fs.unlinkSync(observation);fs.rmSync(directory,{recursive:true,force:true});}
});
