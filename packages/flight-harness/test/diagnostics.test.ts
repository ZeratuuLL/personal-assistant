import './isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {projectRoot} from '../src/config.js';
import { withDiagnostics, diagnosticStep, diagnosticDeltaCurrency, diagnosticUnitedTimings, startDiagnosticLog, completeDiagnosticLog, reportFailure } from '../src/diagnostics.js';
import { FlightError } from '../src/errors.js';
// Test scratch stays in the checkout's ignored .dev folder, never the system temp folder.
const scratch=(name:string)=>{const dir=path.join(projectRoot,'.dev','flight-diagnostics-tests',name+randomBytes(4).toString('hex'));fs.mkdirSync(dir,{recursive:true});return dir;};
test('safe diagnostic file preserves operation, code, steps and private permissions',async()=>{
 const dir=scratch('flight-log-test-');
 try{await withDiagnostics(async()=>{
  diagnosticStep('operation-started');diagnosticStep('session-check');
  const result=reportFailure(new FlightError('AUTH_INTERACTION_REQUIRED'),{source:'alaska',profile:'lifeng_wei',operation:'search'},dir);
  assert.equal(result.exitCode,7);assert.match(result.text,/lifeng_wei.*search.*alaska/);assert.ok(result.logPath);
  const log=JSON.parse(fs.readFileSync(result.logPath!,'utf8'));assert.equal(log.code,'AUTH_INTERACTION_REQUIRED');assert.deepEqual(log.events.map((e:any)=>e.step),['operation-started','session-check']);
  assert.equal(fs.statSync(result.logPath!).mode&0o777,0o600);assert.equal(fs.statSync(path.dirname(result.logPath!)).mode&0o777,0o700);
 });}finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('unknown exceptions, causes and invalid context cannot leak into logs',()=>{
 const dir=scratch('flight-log-test-');
 try{
  const error=new Error('password=SECRET https://example.com?token=SECRET',{cause:new Error('cookie=SECRET')});
  const result=reportFailure(error,{profile:'secret\nSECRET',source:'https://SECRET',operation:'search'},dir);
  assert.equal(result.exitCode,12);assert.doesNotMatch(result.text,/SECRET/);assert.doesNotMatch(fs.readFileSync(result.logPath!,'utf8'),/SECRET|example\.com/);
  const failed=reportFailure(error,{},path.join(dir,'missing','nested'));assert.equal(failed.logPath,undefined);assert.match(failed.text,/could not be saved/);assert.equal(failed.exitCode,12);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('a dotted profile alias is kept in the context; dots stay out of the source and operation, and unsafe dots out of the profile',()=>{
 const dir=scratch('flight-log-test-');
 try{
  const context=(given:{source:string;profile:string;operation:string})=>{const log=JSON.parse(fs.readFileSync(reportFailure(new FlightError('NETWORK_ERROR'),given,dir).logPath!,'utf8'));return [log.source,log.profile,log.operation];};
  assert.deepEqual(context({source:'alaska',profile:'lifeng.wei',operation:'search'}),['alaska','lifeng.wei','search']);
  assert.deepEqual(context({source:'ala.ska',profile:'lifeng.wei',operation:'se.arch'}),[undefined,'lifeng.wei',undefined]);
  for(const profile of ['.lifeng','lifeng.','lifeng..wei','lifeng.wei\n','a'.repeat(16)+'.'+'b'.repeat(16)])assert.deepEqual(context({source:'alaska',profile,operation:'search'}),['alaska',undefined,'search']);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('concurrent operation traces stay isolated',async()=>{
 const dir=scratch('flight-log-test-');
 try{const outputs=await Promise.all(['cache-hit','session-check'].map(step=>withDiagnostics(async()=>{
  diagnosticStep(step as 'cache-hit'|'session-check');await Promise.resolve();return reportFailure(new FlightError('NETWORK_ERROR'),{},dir);
 })));assert.notEqual(outputs[0]!.logPath,outputs[1]!.logPath);
 assert.deepEqual(outputs.map(o=>JSON.parse(fs.readFileSync(o.logPath!,'utf8')).events.map((e:any)=>e.step)),[['cache-hit'],['session-check']]);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('public failures include concise login/setup guidance without opening their diagnostic',()=>{
 const dir=scratch('flight-guidance-test-');
 try {
  for(const [code,reason] of [
    ['SEARCH_NOT_IMPLEMENTED','Flight search is not implemented'],
    ['FARE_DATA_UNAVAILABLE','did not finish loading fares'],
    ['UNEXPECTED_RESPONSE','response could not be interpreted'],
    ['KEYCHAIN_SETUP_REQUIRED','Credential setup is required'],
    ['VERIFICATION_REQUIRED','Login needs provider verification'],
    ['CREDENTIAL_REJECTED','Saved credentials were rejected'],
    ['RECOVERY_FAILED','Login could not be restored automatically'],
  ] as const){
    const result=reportFailure(new FlightError(code),{operation:'search',source:'alaska',profile:'fixture'},dir);
    assert.ok(result.text.includes(reason));assert.ok(result.text.includes('Logs saved at'));
  }
 } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('currency observations allow only bounded enum shapes and never arbitrary page data',async()=>{
 const {validDeltaCurrencyDiagnostic,validDeltaDomSearchResult}=await import('../../browser-extension/src/delta-dom-search-protocol.js');
 const node={parent:-1,tag:'button',role:'radio',selected:'none',pressed:'none',checked:'true',inputChecked:null,disabled:false,visible:true,display:'other',text:'usd',ariaLabel:'empty',ariaHidden:'none',selectedClass:false};
 const observation={truncated:false,nodes:[node],flightRows:0,visibility:'hidden',readyState:'complete'};assert.ok(validDeltaCurrencyDiagnostic(observation));assert.ok(validDeltaCurrencyDiagnostic({...observation,response:'usd'}));assert.equal(validDeltaCurrencyDiagnostic({...observation,response:'SECRET'}),false);
 assert.ok(validDeltaDomSearchResult({status:'search-error',reason:'fare-currency',currency:observation}));
 assert.equal(validDeltaDomSearchResult({status:'search-error',reason:'query-mismatch',currency:observation}),false);
 for(const invalid of [{...observation,secret:'SECRET'},{...observation,nodes:Array(33).fill(node)},...['tag','role','selected','pressed','checked','display','text','ariaLabel','ariaHidden'].map(key=>({...observation,nodes:[{...node,[key]:'SECRET'}]})),{...observation,nodes:[{...node,checked:true}]},{...observation,nodes:[{...node,parent:1}]}])assert.equal(validDeltaCurrencyDiagnostic(invalid),false);
 const dir=scratch('flight-currency-log-');
 try{await withDiagnostics(async()=>{diagnosticDeltaCurrency({...observation,secret:'SECRET'});diagnosticDeltaCurrency(observation);const result=reportFailure(new FlightError('UNEXPECTED_RESPONSE'),{},dir);const raw=fs.readFileSync(result.logPath!,'utf8');assert.doesNotMatch(raw,/SECRET/);assert.deepEqual(JSON.parse(raw).deltaCurrency,observation);});}finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('successful United diagnostics retain only validated run timings in private files',async()=>{
 const root=scratch('flight-timing-test-');
 try{await withDiagnostics(async()=>{
  const file=startDiagnosticLog({source:'united',profile:'fixture',operation:'search'},root)!;
  const timings=['account-before','search-navigation','outbound-capture','account-after'].map((stage,i)=>({stage,elapsedMs:i*100}));
  diagnosticUnitedTimings([{stage:'PRIVATE',elapsedMs:0}]);completeDiagnosticLog();
  assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).unitedTimings,undefined);
  diagnosticUnitedTimings(timings);timings[0]!.stage='PRIVATE';completeDiagnosticLog();
  const raw=fs.readFileSync(file,'utf8');assert.doesNotMatch(raw,/PRIVATE/);assert.equal(JSON.parse(raw).unitedTimings.length,4);assert.equal(JSON.parse(raw).status,'complete');assert.equal(fs.statSync(file).mode&0o777,0o600);
 });}finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('failed United diagnostics retain validated partial timings and costs without private fields',async()=>{
 const {diagnosticUnitedCost}=await import('../src/diagnostics.js');
 const root=scratch('flight-cost-test-');
 try{await withDiagnostics(async()=>{
  const file=startDiagnosticLog({source:'united',profile:'fixture',operation:'search'},root)!;
  const timings=[{stage:'account-before',elapsedMs:100}];const cost={calls:2,readyMs:10,runMs:30,pollMs:150};
  diagnosticUnitedTimings(timings,true);diagnosticUnitedCost(cost);
  diagnosticUnitedCost({...cost,private:'PRIVATE'});cost.calls=999;
  const result=reportFailure(new FlightError('SEARCH_TIMEOUT'),{source:'united',profile:'fixture'},root);
  assert.equal(result.logPath,file);const raw=fs.readFileSync(file,'utf8'),saved=JSON.parse(raw);
  assert.doesNotMatch(raw,/PRIVATE/);assert.deepEqual(saved.unitedTimings,timings);assert.equal(saved.unitedCost.calls,2);assert.equal(saved.status,'failed');assert.equal(fs.statSync(file).mode&0o777,0o600);
 });}finally{fs.rmSync(root,{recursive:true,force:true});}
});


test('Delta fare failure snapshots are validated, cloned and retained in the ordinary private log',async()=>{
 const {diagnosticDeltaFarePanel}=await import('../src/diagnostics.js');
 const state={skeletons:1,cards:0,matchingCards:0,lists:0,visibleLists:0,listItems:0,truncated:false,visibility:'hidden',readyState:'complete'};
 const panel={phase:'outbound',rowIndex:1,rowCount:3,cabin:'BMAIN',open:{disposition:'clicked',before:{...state,skeletons:0}},last:state,pollAttempts:65,elapsedMs:20101};
 const expected=structuredClone(panel),root=scratch('delta-panel-log-');
 try{await withDiagnostics(async()=>{
  const file=startDiagnosticLog({source:'delta',profile:'fixture',operation:'search'},root)!;
  diagnosticDeltaFarePanel({...panel,private:'PRIVATE'});completeDiagnosticLog();assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).deltaFarePanel,undefined);
  diagnosticDeltaFarePanel(panel);panel.open.disposition='PRIVATE';panel.last.visibility='PRIVATE';
  const result=reportFailure(new FlightError('FARE_DATA_UNAVAILABLE'),{source:'delta',profile:'fixture'},root);
  assert.equal(result.logPath,file);const raw=fs.readFileSync(file,'utf8');assert.doesNotMatch(raw,/PRIVATE/);assert.deepEqual(JSON.parse(raw).deltaFarePanel,expected);assert.equal(fs.statSync(file).mode&0o777,0o600);
 });}finally{fs.rmSync(root,{recursive:true,force:true});}
});

 test('United list diagnostics stay isolated, validated and cloned in saved failures',async()=>{
 const {diagnosticUnitedList}=await import('../src/diagnostics.js');const root=scratch('united-list-log-');
 try{for(const live of [false,true])await withDiagnostics(async()=>{
 if(live)startDiagnosticLog({source:'united',profile:'fixture'},root);
 const list={displayed:20,total:80,visibleRows:20,truncated:false,controls:[{label:'show-more',enabled:true,counterDepth:1}]};
 diagnosticUnitedList(list);diagnosticUnitedList({...list,private:'PRIVATE'});list.controls[0]!.label='PRIVATE';
 const output=reportFailure(new FlightError('UNEXPECTED_RESPONSE'),{source:'united',profile:'fixture'},root);const raw=fs.readFileSync(output.logPath!,'utf8'),saved=JSON.parse(raw);assert.doesNotMatch(raw,/PRIVATE/);assert.equal(saved.unitedList.controls[0].label,'show-more');assert.equal(saved.unitedList.total,80);
 });}finally{fs.rmSync(root,{recursive:true,force:true});}
 });


test('Delta layout evidence is validated and cloned in both live and final private logs',async()=>{
 const {diagnosticDeltaLayout}=await import('../src/diagnostics.js');const root=scratch('delta-layout-log-');
 try{for(const live of [false,true])await withDiagnostics(async()=>{
  const file=live?startDiagnosticLog({source:'delta',profile:'fixture',operation:'search'},root):undefined;
  const layout={kind:'details',phase:'outbound',action:'read-details',rowIndex:1,rowCount:3,truncated:false,dialogs:[{kind:'shopping-product',segmentHosts:0,visibleSegmentNumbers:0}],responseRefusal:'details-response-segment-time'};
  const expected=structuredClone(layout);diagnosticDeltaLayout({...layout,private:'PRIVATE'});
  if(file){completeDiagnosticLog();assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).deltaLayout,undefined);}
  diagnosticDeltaLayout(layout);layout.dialogs[0]!.kind='PRIVATE';diagnosticDeltaLayout({...expected,responseRefusal:'PRIVATE'});
  const result=reportFailure(new FlightError('UNEXPECTED_RESPONSE'),{source:'delta',profile:'fixture'},root);
  if(file)assert.equal(result.logPath,file);
  const raw=fs.readFileSync(result.logPath!,'utf8');assert.doesNotMatch(raw,/PRIVATE/);assert.deepEqual(JSON.parse(raw).deltaLayout,expected);assert.equal(fs.statSync(result.logPath!).mode&0o777,0o600);
 });}finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('Delta injection diagnostics preserve safe enums and omit native exception details',async()=>{
 const {diagnosticDeltaInjection}=await import('../src/diagnostics.js');
 const root=scratch('flight-injection-log-');
 const observation={phase:'outbound',action:'open-filter',substep:'observer-read',point:'run',kind:'native-error',native:'script-type',actionEffect:'not-attempted'};
 try{for(const live of [false,true])await withDiagnostics(async()=>{
  if(live)startDiagnosticLog({source:'delta',profile:'fixture',operation:'search'},root);
  diagnosticDeltaInjection(observation);diagnosticDeltaInjection({...observation,message:'PRIVATE'});
  const result=reportFailure(new FlightError('UNEXPECTED_RESPONSE'),{},root);
  const raw=fs.readFileSync(result.logPath!,'utf8');assert.doesNotMatch(raw,/PRIVATE/);
  assert.deepEqual(JSON.parse(raw).deltaInjection,observation);assert.equal(fs.statSync(result.logPath!).mode&0o777,0o600);
 });}finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('a failing command saves its log under the application folder and nothing under the temp folder',async()=>{
 const {spawnSync}=await import('node:child_process');
 const base=scratch('failing-run-'),home=path.join(base,'home'),temp=path.join(base,'temp');fs.mkdirSync(home);fs.mkdirSync(temp);
 try{
  const env:NodeJS.ProcessEnv={...process.env,HOME:home,TMPDIR:temp};delete env.NODE_TEST_CONTEXT;
  const run=spawnSync(process.execPath,['--import','tsx',path.join(projectRoot,'packages/flight-harness/src/cli.ts'),'search','--source','alaska','--profile','fixture','--origin','SEA','--destination','SEA','--depart','2099-01-01'],{cwd:projectRoot,env,encoding:'utf8'});
  assert.equal(run.status,2,run.stderr);
  const lines=run.stderr.trimEnd().split('\n');
  assert.equal(lines.at(-2),'Error code: INVALID_INPUT');
  const runs=fs.realpathSync(path.join(home,'Library','Application Support','Personal Assistant','runs','flight'));
  const file=lines.at(-1)!.replace(/^Logs saved at /,'');assert.notEqual(file,lines.at(-1));
  assert.equal(path.dirname(path.dirname(fs.realpathSync(file))),runs);assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).code,'INVALID_INPUT');
  assert.equal(fs.statSync(file).mode&0o777,0o600);assert.equal(fs.statSync(path.dirname(file)).mode&0o777,0o700);
  // The TypeScript loader keeps its own compile cache in the temp folder; no flight log may join it.
  const written=(fs.readdirSync(temp,{recursive:true}) as string[]).filter(name=>/diagnostic|flight/i.test(name));
  assert.deepEqual(written,[]);
 }finally{fs.rmSync(base,{recursive:true,force:true});}
});
