import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {validDeltaCurrencyDiagnostic,validDeltaCurrencyMatch,validDeltaDomPageResult,validDeltaDomSearchResult} from '../src/delta-dom-search-protocol.js';
import {withDiagnostics,diagnosticDeltaCurrency,startDiagnosticLog,reportFailure} from '../../flight-harness/src/diagnostics.js';import {FlightError} from '../../flight-harness/src/errors.js';
const match={phase:'outbound',action:'show-more-results',total:38,loaded:20,proofRows:38,matchedRows:19,uniqueProofRows:38,uniqueLoadedRows:20,unpairedRows:0,fields:{origin:0,destination:0,departureDate:0,departureTime:1,arrivalDate:0,arrivalTime:0,duration:0,stops:0}};
const diagnostic={flightRows:20,visibility:'hidden',readyState:'complete',truncated:false,nodes:[],match};
test('currency comparison diagnostics accept only bounded counts and mismatch errors',()=>{
 assert.ok(validDeltaCurrencyMatch(match));assert.ok(validDeltaCurrencyDiagnostic(diagnostic));
 for(const kind of ['state','status']){assert.ok((kind==='state'?validDeltaDomPageResult:validDeltaDomSearchResult)({[kind]:kind==='state'?'error':'search-error',reason:'fare-currency-response-mismatch',currency:diagnostic}));for(const reason of ['fare-currency-tabs-absent','fare-currency','query-mismatch'])assert.equal((kind==='state'?validDeltaDomPageResult:validDeltaDomSearchResult)({[kind]:kind==='state'?'error':'search-error',reason,currency:diagnostic}),false);}
 for(const bad of [{...match,secret:'PRIVATE'},{...match,action:'PRIVATE'},{...match,phase:'PRIVATE'},...['total','loaded','proofRows','uniqueProofRows','uniqueLoadedRows'].flatMap(k=>[0,51,-1,1.5,'PRIVATE'].map(v=>({...match,[k]:v}))),{...match,matchedRows:21},{...match,uniqueLoadedRows:21},{...match,unpairedRows:21},{...match,fields:{...match.fields,departureTime:21}},{...match,fields:{...match.fields,extra:1}},{...match,unpairedRows:20},{...match,fields:{...match.fields,origin:'PRIVATE'}}])assert.equal(validDeltaCurrencyMatch(bad),false,JSON.stringify(bad));
});
test('currency comparison counts survive private log writers as a clone, without arbitrary values',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'delta-match-log-'));try{for(const live of [false,true])await withDiagnostics(async()=>{
 if(live)startDiagnosticLog({source:'delta',profile:'fixture',operation:'search'},root);const value=structuredClone(diagnostic);diagnosticDeltaCurrency(value);value.match.fields.departureTime=99;diagnosticDeltaCurrency({...diagnostic,secret:'PRIVATE'});
 const result=reportFailure(new FlightError('UNEXPECTED_RESPONSE'),{source:'delta',profile:'fixture',operation:'search'},root),raw=fs.readFileSync(result.logPath!,'utf8');assert.deepEqual(JSON.parse(raw).deltaCurrency,diagnostic);assert.doesNotMatch(raw,/PRIVATE/);assert.equal(fs.statSync(result.logPath!).mode&0o777,0o600);
 });}finally{fs.rmSync(root,{recursive:true,force:true});}
});
