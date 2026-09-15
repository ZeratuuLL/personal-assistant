import test from 'node:test';
import assert from 'node:assert/strict';
import {validDeltaDomSearchResult,deltaExecutionStages,deltaExecutionCauses} from '../src/delta-dom-search-protocol.js';
test('Delta diagnostic result accepts only closed execution and picker contexts',()=>{
 for(const stage of deltaExecutionStages)for(const cause of deltaExecutionCauses)assert.equal(validDeltaDomSearchResult({status:'search-error',reason:`execution-${stage}-${cause}`}),true);
 for(const picker of ['origin','destination'])for(const origin of ['committed','unresolved'])for(const destination of ['committed','unresolved'])for(const choice of ['unpicked','picked','reopened'])assert.equal(validDeltaDomSearchResult({status:'search-error',reason:`form-picker-${picker}-origin-${origin}-destination-${destination}-choice-${choice}`}),true);
 for(const reason of ['execution-read-fares-secret','execution-secret-injection-failed','form-picker-origin-origin-1234-destination-unresolved'])assert.equal(validDeltaDomSearchResult({status:'search-error',reason}),false);
 assert.equal(validDeltaDomSearchResult({status:'search-error',reason:'execution-read-fares-injection-failed',message:'raw website data'}),false);
});


test('Delta fare diagnostics accept only bounded snapshots and matching failure placements',async()=>{
 const {validDeltaFarePanelState,validDeltaFareOpen,validDeltaFarePanelDiagnostic,validDeltaDomPageResult}=await import('../src/delta-dom-search-protocol.js');
 const state={skeletons:1,cards:3,matchingCards:2,lists:2,visibleLists:1,listItems:3,truncated:false,visibility:'hidden',readyState:'complete'};
 const open={disposition:'clicked',before:state};
 const panel={phase:'outbound',rowIndex:1,rowCount:3,cabin:'BMAIN',open,last:state,pollAttempts:42,elapsedMs:20001};
 assert.ok(validDeltaFarePanelDiagnostic(panel));assert.ok(validDeltaFarePanelDiagnostic({...panel,open:null,last:null}));
 for(const disposition of ['clicked','skipped-loading','skipped-ready'])assert.ok(validDeltaFareOpen({...open,disposition}));
 for(const visibility of ['visible','hidden','other'])for(const readyState of ['loading','interactive','complete'])assert.ok(validDeltaFarePanelState({...state,visibility,readyState}));
 for(const key of ['skeletons','cards','matchingCards','lists','visibleLists','listItems'])for(const value of [-1,33,0.5,'1',NaN])assert.equal(validDeltaFarePanelState({...state,[key]:value}),false);
 for(const invalid of [{...state,secret:'PRIVATE'},{...state,visibility:'PRIVATE'},{...state,readyState:'PRIVATE'},{...state,truncated:1},{...state,matchingCards:4},{...state,visibleLists:3}])assert.equal(validDeltaFarePanelState(invalid),false);
 for(const invalid of [{...panel,secret:'PRIVATE'},{...panel,phase:'PRIVATE'},{...panel,cabin:'PRIVATE'},{...panel,rowIndex:3},{...panel,rowIndex:-1},{...panel,rowCount:51},{...panel,rowCount:0},{...panel,pollAttempts:Number.MAX_SAFE_INTEGER+1},{...panel,elapsedMs:Number.MAX_SAFE_INTEGER+1},{...panel,elapsedMs:-1},{...panel,open:{...open,secret:'PRIVATE'}},{...panel,last:{...state,secret:'PRIVATE'}}])assert.equal(validDeltaFarePanelDiagnostic(invalid),false);
 assert.ok(validDeltaDomPageResult({state:'acted',fareOpen:open}));assert.ok(validDeltaDomPageResult({state:'waiting',reason:'fare-panel-skeleton',farePanel:state}));
 assert.ok(validDeltaDomSearchResult({status:'search-error',reason:'fare-panel-skeleton',farePanel:panel}));
 for(const invalid of [{state:'error',reason:'fare-panel-skeleton',farePanel:state},{state:'waiting',reason:'query-mismatch',farePanel:state},{state:'waiting',farePanel:state},{state:'acted',farePanel:state},{state:'acted',fareOpen:{...open,private:'PRIVATE'}}])assert.equal(validDeltaDomPageResult(invalid),false);
 for(const invalid of [{status:'search-error',reason:'query-mismatch',farePanel:panel},{status:'search-error',reason:'fare-panel-skeleton',farePanel:panel,private:'PRIVATE'},{status:'captured',farePanel:panel},{status:'account-required',farePanel:panel}])assert.equal(validDeltaDomSearchResult(invalid),false);
});
