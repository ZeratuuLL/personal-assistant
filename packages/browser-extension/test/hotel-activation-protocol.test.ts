import test from 'node:test';
import assert from 'node:assert/strict';
import {discoveryAction,discoveryKind,discoveryBytes,validActivationComparison,validDiscoveryEvidence,validDiscoveryRequest,validDiscoveryResult,discoveryMatchesRequest,type HotelDiscoveryRequest,type HotelActivationComparison} from '../src/hotel/discovery-protocol.js';
import type {HotelEntryEvidence} from '../src/hotel/discovery-page.js';
const request:HotelDiscoveryRequest={source:'hyatt',profile:'fixture',action:discoveryAction,step:'entry-activation-check'};
const layout={totalElements:20,nativeControls:10,visibleNativeControls:8,authExcludedControls:1,openShadowHosts:2,frames:1};
const evidence=():HotelEntryEvidence=>({readyState:'complete',controls:[{tag:'input',type:'text',name:'destination',id:null,role:null,testId:null,label:'Destination',relevance:'search'}],links:[],scripts:[],config:{nextData:false,nextRoot:false,envKeys:[]},layout});
const comparison=():HotelActivationComparison=>({before:{visibility:'hidden',searchControls:0,unknownControls:5,layout},afterVisibility:'visible',restoration:'restored'});
const ready=()=>({kind:discoveryKind,source:'hyatt',profile:'fixture',context:'unverified-browser',observedAt:1,outcome:'ready',phase:'completed',evidence:evidence(),comparison:comparison()});
test('comparison is an explicit Hyatt-only request with no arbitrary browser input',()=>{
 assert.ok(validDiscoveryRequest(request));assert.ok(validDiscoveryRequest({...request,step:'entry'}));
 for(const source of ['marriott','hilton','ihg'])assert.equal(validDiscoveryRequest({...request,source}),false);
 for(const step of ['active','entry-activation','',true,[]])assert.equal(validDiscoveryRequest({...request,step}),false);
 for(const field of ['url','tabId','selector','script','focusWindow'])assert.equal(validDiscoveryRequest({...request,[field]:'x'}),false);
});
test('mode correlation requires the comparison key for failures as well as success',()=>{
 assert.ok(discoveryMatchesRequest(ready(),request));
 const failure={...ready(),outcome:'permission-required',phase:'initialization',evidence:null,comparison:null};
 assert.ok(discoveryMatchesRequest(failure,request));
 const {comparison:ignored,...ordinary}=ready();
 assert.equal(discoveryMatchesRequest(ordinary,request),false);
 assert.ok(discoveryMatchesRequest(ordinary,{...request,step:'entry'}));
 assert.equal(discoveryMatchesRequest(ready(),{...request,step:'entry'}),false);
 assert.equal(validDiscoveryResult({...failure,comparison:comparison()}),false);
 assert.equal(validDiscoveryResult({...ready(),comparison:null}),false);
 assert.equal(validDiscoveryResult({...ready(),source:'marriott'}),false);
 assert.equal(validDiscoveryResult({...ready(),evidence:{...evidence(),layout:undefined}}),false);
 assert.ok(validDiscoveryResult({...failure,outcome:'activation-unavailable',phase:'activation'}));
 assert.equal(validDiscoveryResult({...failure,outcome:'activation-unavailable'}),false);
 const {comparison:unused,...unavailable}={...failure,outcome:'activation-unavailable',phase:'activation'};
 assert.equal(validDiscoveryResult(unavailable),false);
 assert.ok(validDiscoveryResult({...failure,outcome:'cleanup-failed',phase:'cleanup'}));
 assert.equal(validDiscoveryResult({...failure,outcome:'cleanup-failed',phase:'inspection'}),false);
});
test('comparison summaries have exact enum, count, layout and privacy-free structure',()=>{
 assert.ok(validActivationComparison(comparison()));
 for(const restoration of ['restored','user-switched','prior-tab-unavailable'])assert.ok(validActivationComparison({...comparison(),restoration}));
 for(const bad of [null,undefined,[],{...comparison(),extra:'x'},{...comparison(),before:{...comparison().before,text:'private'}},{...comparison(),before:{...comparison().before,layout:{...layout,frames:21}}}])assert.equal(validActivationComparison(bad),false);
 for(const bad of [['visible'],true,0,'unknown',null,undefined]){
  assert.equal(validActivationComparison({...comparison(),afterVisibility:bad}),false);
  assert.equal(validActivationComparison({...comparison(),before:{...comparison().before,visibility:bad}}),false);
 }
 for(const bad of [['restored'],true,'failed',null])assert.equal(validActivationComparison({...comparison(),restoration:bad}),false);
 for(const key of ['searchControls','unknownControls'])for(const bad of [-1,41,0.5,'1',NaN,null])assert.equal(validActivationComparison({...comparison(),before:{...comparison().before,[key]:bad}}),false);
 assert.equal(validActivationComparison({...comparison(),before:{...comparison().before,searchControls:30,unknownControls:11}}),false);
 assert.ok(validActivationComparison({...comparison(),before:{...comparison().before,searchControls:30,unknownControls:10}}));
});
test('comparison caps evidence independently without tightening ordinary discovery',()=>{
 let large=evidence();
 for(let length=900;length<=980;length++){
  large={...evidence(),scripts:Array.from({length:24},(_,i)=>'https://www.hyatt.com/assets/'+String(i)+'x'.repeat(length)+'.js')};
  if(discoveryBytes(large)>23*1024)break;
 }
 assert.ok(discoveryBytes(large)>23*1024);assert.ok(validDiscoveryEvidence(large,'hyatt'));
 const {comparison:unused,...ordinary}=ready();assert.ok(validDiscoveryResult({...ordinary,evidence:large}));
 assert.equal(validDiscoveryResult({...ready(),evidence:large}),false);
 const empty={...evidence(),controls:[]};
 assert.ok(validDiscoveryResult({...ready(),outcome:'entry-unrecognized',phase:'inspection',evidence:empty}));
 assert.equal(validDiscoveryResult({...ready(),outcome:'entry-unrecognized',phase:'inspection',evidence:empty,comparison:null}),false);
});
