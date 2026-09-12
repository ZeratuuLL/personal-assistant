import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {validDeltaListDiagnostic,validDeltaDomPageResult,validDeltaDomSearchResult} from '../src/delta-dom-search-protocol.js';
import {withDiagnostics,diagnosticDeltaList,reportFailure,startDiagnosticLog} from '../../flight-harness/src/diagnostics.js';
import {FlightError} from '../../flight-harness/src/errors.js';
const list={total:39,visibleGrids:35,allGrids:35,indexedGrids:35,otherGrids:0,indices:Array.from({length:35},(_,i)=>i),truncated:false,controls:[{label:'show-more',enabled:true}]};
test('Delta row-count diagnostics are finite, reason-specific and exclude private page data',()=>{
 assert.ok(validDeltaListDiagnostic(list));assert.ok(validDeltaDomPageResult({state:'waiting',reason:'row-count-mismatch',list}));assert.ok(validDeltaDomSearchResult({status:'search-error',reason:'row-count-mismatch',list}));
 for(const bad of [{...list,secret:'PRIVATE'},{...list,total:51},{...list,allGrids:-1},{...list,visibleGrids:10001},{...list,indices:Array(52).fill(1)},{...list,indices:[1.5]},{...list,controls:[{label:'PRIVATE',enabled:true}]},{...list,controls:[{label:'show-more',enabled:true,url:'PRIVATE'}]}])assert.equal(validDeltaListDiagnostic(bad),false);
 assert.equal(validDeltaDomPageResult({state:'error',reason:'row-count-mismatch',list}),false);assert.equal(validDeltaDomPageResult({state:'waiting',reason:'query-mismatch',list}),false);assert.equal(validDeltaDomSearchResult({status:'search-error',reason:'timed-out',list}),false);
});
test('Delta list logs are cloned, private and consistent for live and terminal writers',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'delta-list-test-'));
 try{for(const live of [false,true])await withDiagnostics(async()=>{
  if(live)startDiagnosticLog({source:'delta',profile:'fixture',operation:'search'},root);
  const data=structuredClone(list);diagnosticDeltaList(data);data.controls[0]!.label='PRIVATE';diagnosticDeltaList({...list,secret:'PRIVATE'});
  const result=reportFailure(new FlightError('UNEXPECTED_RESPONSE'),{source:'delta',profile:'fixture',operation:'search'},root),raw=fs.readFileSync(result.logPath!,'utf8');assert.doesNotMatch(raw,/PRIVATE/);assert.deepEqual(JSON.parse(raw).deltaList,list);assert.equal(fs.statSync(result.logPath!).mode&0o777,0o600);
 });}finally{fs.rmSync(root,{recursive:true,force:true});}
});
