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

test('r5 actual bundled CLI forwards optional ID and preserves owned/borrowed sanitized failure context',async()=>{
 for(const existing of [false,true]){
 const request={source:'marriott' as const,profile:'synthetic',action:marriottNativeSearchAction,destination:'Miami',optionLabel:'MiamiFL, USA',...(existing?{tabId:321}:{})} as const;
 const result={...emptyMarriottNativeSearch(request,'site-changed','selection',{stage:'input-readiness' as const,reason:'input-missing' as const}),failureContext:{status:'captured' as const,page:{state:'ready' as const,evidence:{readyState:'complete' as const,controls:[],links:[],scripts:[],config:{nextData:false,nextRoot:false,envKeys:[]},layout:{totalElements:48,nativeControls:3,visibleNativeControls:2,authExcludedControls:1,openShadowHosts:0,frames:0},pageText:[{kind:'heading' as const,text:'Destination search unavailable'}]}}}};
 assert.ok(validMarriottNativeSearchResult(result));const directory=fs.mkdtempSync(path.join(os.tmpdir(),'marriott-readiness-cli-'));let observation:string|undefined;
 try{
  // Bundle the real fixed CLI and replace only its already-tested wrapper with
  // a validated synthetic response. This is CLI delivery regression, not live
  // provider acceptance, and never reads an installed connection or profile.
  const bundle=await build({entryPoints:['scripts/hotel-observation/marriott-native-search.mts'],bundle:true,write:false,format:'esm',platform:'node',target:'node22',logLevel:'silent',plugins:[{name:'native-wrapper-response',setup(builder){builder.onResolve({filter:/\/marriott-native-search\.js$/},()=>({path:'native-wrapper',namespace:'synthetic'}));builder.onLoad({filter:/.*/,namespace:'synthetic'},()=>({contents:'export async function submitMarriottNativeSearch(...args){if(args[5]?.existingTabId!=='+(existing?'321':'undefined')+')throw Error(\"Wrong explicit ID forwarding\");return '+JSON.stringify(result)+'}',loader:'js'}));}}]});
  const file=path.join(directory,'cli.mjs');fs.writeFileSync(file,bundle.outputFiles[0]!.text,{mode:0o600});const outcome=spawnSync(process.execPath,[file,...flags,...(existing?['--tab-id','321']:[])],{env:{...process.env,HOTEL_DEV_OBSERVATION:'1'},encoding:'utf8'});
  assert.equal(outcome.status,1);assert.equal(outcome.stderr,'');assert.match(outcome.stdout,/site-changed at selection/);assert.match(outcome.stdout,/selection unverified; submission not-attempted; navigation not-observed/);assert.match(outcome.stdout,/Same-page readiness context: captured\. Original failure preserved\./);assert.match(outcome.stdout,/Public controls: 0; elements: 48; frames: 0/);assert.match(outcome.stdout,/Counts do not establish.*cause/);assert.match(outcome.stdout,/Public heading: Destination search unavailable/);if(existing)assert.match(outcome.stdout,/Explicit existing-tab search; the tool leaves that tab open/);else assert.doesNotMatch(outcome.stdout,/Explicit existing-tab/);
  observation=outcome.stdout.match(/Sanitized observation: ([^\n]+)/)?.[1];assert.ok(observation);assert.equal(path.dirname(observation),path.join(os.tmpdir(),'hotel-dev-observations'));assert.deepEqual(JSON.parse(fs.readFileSync(observation,'utf8')),result);
 }finally{if(observation)fs.unlinkSync(observation);fs.rmSync(directory,{recursive:true,force:true});}
 }
});

test('r5 strict decimal optional tab ID rejects coercions and duplicates before developer/device access without echo',()=>{
 const env={...process.env};delete env.HOTEL_DEV_OBSERVATION;
 for(const id of ['','0','00','01','-1','+1','1.0','1e2','0x20',' 1','1 ','2147483648','99999999999','person@example.com']){
  const result=spawnSync(process.execPath,[...command,...flags,'--tab-id',id],{env,encoding:'utf8'});assert.equal(result.status,1);assert.equal(result.stdout,'');assert.match(result.stderr,id==='-1'?/MARRIOTT_NATIVE_SEARCH_FAILED: Check the fixed arguments/:/INVALID_MARRIOTT_NATIVE_SEARCH_INPUT/);assert.doesNotMatch(result.stderr,/person@example.com|MARRIOTT_NATIVE_SEARCH_DEVELOPMENT_ONLY/);
 }
 const repeated=spawnSync(process.execPath,[...command,...flags,'--tab-id','1','--tab-id','2'],{env,encoding:'utf8'});assert.equal(repeated.status,1);assert.match(repeated.stderr,/INVALID_MARRIOTT_NATIVE_SEARCH_INPUT/);
 for(const id of ['1','2147483647']){const result=spawnSync(process.execPath,[...command,...flags,'--tab-id',id],{env,encoding:'utf8'});assert.equal(result.status,1);assert.match(result.stderr,/MARRIOTT_NATIVE_SEARCH_DEVELOPMENT_ONLY/);assert.doesNotMatch(result.stderr,/INVALID_MARRIOTT_NATIVE_SEARCH_INPUT/);}
});


test('r7 actual fixed CLI displays and saves each finite native selection reason without raw state',async()=>{
 for(const reason of ['no-option','ambiguous','option-unusable','post-click'] as const){
  const request={source:'marriott' as const,profile:'synthetic',action:marriottNativeSearchAction,destination:'Miami',optionLabel:'MiamiFL, USA',tabId:321} as const;
  const result={...emptyMarriottNativeSearch(request,'selection-unverified','completed'),selectionReason:reason,selectionEvidence:reason==='post-click'?{reason:'value-mismatch' as const,acceptedDestination:'Miami Area'}:null,controls:[]};assert.ok(validMarriottNativeSearchResult(result));
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'marriott-selection-cli-'));let observation:string|undefined;
  try{
   const bundle=await build({entryPoints:['scripts/hotel-observation/marriott-native-search.mts'],bundle:true,write:false,format:'esm',platform:'node',target:'node22',logLevel:'silent',plugins:[{name:'native-reason-response',setup(builder){builder.onResolve({filter:/\/marriott-native-search\.js$/},()=>({path:'native-wrapper',namespace:'synthetic'}));builder.onLoad({filter:/.*/,namespace:'synthetic'},()=>({contents:'export async function submitMarriottNativeSearch(...args){if(args[5]?.existingTabId!==321)throw Error("Wrong ID forwarding");return '+JSON.stringify(result)+'}',loader:'js'}));}}]});
   const file=path.join(directory,'cli.mjs');fs.writeFileSync(file,bundle.outputFiles[0]!.text,{mode:0o600});const answer=spawnSync(process.execPath,[file,...flags,'--tab-id','321'],{env:{...process.env,HOTEL_DEV_OBSERVATION:'1'},encoding:'utf8'});
   observation=answer.stdout.match(/Sanitized observation: ([^\n]+)/)?.[1];
   assert.equal(answer.status,0);assert.equal(answer.stderr,'');assert.ok(answer.stdout.includes('Selection reason: '+reason+'.'));if(reason==='post-click')assert.match(answer.stdout,/Post-click evidence: value-mismatch; accepted destination: Miami Area/);else assert.doesNotMatch(answer.stdout,/Post-click evidence/);assert.match(answer.stdout,/selection-unverified at completed/);assert.match(answer.stdout,/submission not-attempted; navigation not-observed/);assert.doesNotMatch(answer.stdout.replace(/^Sanitized observation:.*$/m,''),/fresh-choice|field value|321/);
   observation=answer.stdout.match(/Sanitized observation: ([^\n]+)/)?.[1];assert.ok(observation);assert.deepEqual(JSON.parse(fs.readFileSync(observation,'utf8')),result);
  }finally{if(observation)fs.unlinkSync(observation);fs.rmSync(directory,{recursive:true,force:true});}
 }
});
