import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {validDeltaQueryDiagnostic,validDeltaDomPageResult,validDeltaDomSearchResult} from '../src/delta-dom-search-protocol.js';
import {validUnitedListDiagnostic} from '../src/united-search-protocol.js';
import {withDiagnostics,diagnosticDeltaQuery,reportFailure,startDiagnosticLog} from '../../flight-harness/src/diagnostics.js';import {FlightError} from '../../flight-harness/src/errors.js';
const query={phase:'outbound',action:'open-filter',check:'travel-dates'};
test('Delta query diagnostics contain only finite checks and stay attached to query failures',()=>{
 assert.ok(validDeltaQueryDiagnostic(query));assert.ok(validDeltaDomPageResult({state:'error',reason:'query-mismatch',query}));assert.ok(validDeltaDomSearchResult({status:'search-error',reason:'query-mismatch',query}));
 for(const bad of [{...query,secret:'PRIVATE'},{...query,phase:'PRIVATE'},{...query,action:'PRIVATE'},{...query,check:'PRIVATE'}])assert.equal(validDeltaQueryDiagnostic(bad),false);
 for(const reason of ['timed-out','row-count-mismatch','page-unrecognized']){assert.equal(validDeltaDomPageResult({state:'error',reason,query}),false);assert.equal(validDeltaDomSearchResult({status:'search-error',reason,query}),false);}
 assert.equal(validDeltaDomPageResult({state:'waiting',reason:'query-mismatch',query}),false);
});
test('Delta query logs are private clones through live and terminal writers',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'delta-query-test-'));try{for(const live of [false,true])await withDiagnostics(async()=>{
 if(live)startDiagnosticLog({source:'delta',profile:'fixture',operation:'search'},root);const data={...query};diagnosticDeltaQuery(data);data.check='PRIVATE';diagnosticDeltaQuery({...query,secret:'PRIVATE'});
 const result=reportFailure(new FlightError('UNEXPECTED_RESPONSE'),{source:'delta',profile:'fixture',operation:'search'},root),raw=fs.readFileSync(result.logPath!,'utf8');assert.deepEqual(JSON.parse(raw).deltaQuery,query);assert.doesNotMatch(raw,/PRIVATE/);assert.equal(fs.statSync(result.logPath!).mode&0o777,0o600);
 });}finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('United reveal refusal metadata is optional, bounded and rejects arbitrary page data',()=>{
 const list={displayed:35,total:39,visibleRows:34,truncated:false,controls:[]};assert.ok(validUnitedListDiagnostic(list));
 for(const guard of ['invalid-count','row-count','button-count','disabled'])assert.ok(validUnitedListDiagnostic({...list,reveal:{guard,matchingButtons:1}}));
 for(const reveal of [{guard:'PRIVATE',matchingButtons:1},{guard:'row-count',matchingButtons:-1},{guard:'row-count',matchingButtons:10001},{guard:'row-count',matchingButtons:1,secret:'PRIVATE'}])assert.equal(validUnitedListDiagnostic({...list,reveal}),false);
});
