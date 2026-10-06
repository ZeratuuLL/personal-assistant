import test from 'node:test';
import assert from 'node:assert/strict';
import {discoveryAction,discoveryKind,discoveryRevision,discoveryBytes,validDiscoveryEvidence,validDiscoveryRequest,validDiscoveryResult,discoveryMatchesRequest,type HotelDiscoveryRequest} from '../src/hotel/discovery-protocol.js';
for(const source of ['marriott','hyatt'] as const){
const request:HotelDiscoveryRequest={source,profile:'fixture',action:discoveryAction,step:'existing-entry',tabId:17};
const failure=()=>({kind:discoveryKind,source,profile:'fixture',context:'unverified-browser',observedAt:1,outcome:'site-changed',phase:'entry-document',evidence:null,inspection:'existing-tab'});
const evidence=()=>({readyState:'complete',controls:[{tag:'input',type:'text',name:null,id:null,role:null,testId:null,label:'Destination',relevance:'search'}],links:[],scripts:[],config:{nextData:false,nextRoot:false,envKeys:[]},layout:{totalElements:1,nativeControls:1,visibleNativeControls:1,authExcludedControls:0,openShadowHosts:0,frames:0}});
test(source+': existing request requires an exact positive integer tab id and current revision',()=>{
 assert.equal(discoveryRevision,14);assert.ok(validDiscoveryRequest(request));
 for(const tabId of [1,2147483647])assert.ok(validDiscoveryRequest({...request,tabId}));
 const {tabId:unused,...missing}=request;assert.equal(validDiscoveryRequest(missing),false);
 for(const tabId of [0,-1,1.5,2147483648,NaN,Infinity,'17','',null,undefined,true])assert.equal(validDiscoveryRequest({...request,tabId}),false);
 for(const source of ['hilton','ihg'])assert.equal(validDiscoveryRequest({...request,source}),false);
 for(const step of ['entry','entry-activation-check'])assert.equal(validDiscoveryRequest({...request,step}),false);
 for(const extra of ['url','script','selector','origin','expected','inspection'])assert.equal(validDiscoveryRequest({...request,[extra]:'untrusted'}),false);
});
test(source+': existing-tab provenance matches only existing requests including finite failure',()=>{
 assert.ok(validDiscoveryResult(failure()));assert.ok(discoveryMatchesRequest(failure(),request));
 const ready={...failure(),outcome:'ready',phase:'completed',evidence:evidence()};
 assert.ok(validDiscoveryResult(ready));assert.ok(discoveryMatchesRequest(ready,request));
 const {inspection:unused,...ordinary}=failure();
 assert.ok(validDiscoveryResult(ordinary));assert.equal(discoveryMatchesRequest(ordinary,request),false);
 assert.ok(discoveryMatchesRequest(ordinary,{source,profile:'fixture',action:discoveryAction,step:'entry'}));
 assert.equal(discoveryMatchesRequest(failure(),{source,profile:'fixture',action:discoveryAction,step:'entry'}),false);
 assert.equal(discoveryMatchesRequest(failure(),{...request,profile:'other'}),false);
 assert.equal(discoveryMatchesRequest(failure(),{...request,source:source==='hyatt'?'marriott':'hyatt'}),false);
 for(const inspection of [null,undefined,'owned-tab','existing',true])assert.equal(validDiscoveryResult({...failure(),inspection}),false);
 for(const phase of ['entry-navigation','activation','cleanup'])assert.equal(validDiscoveryResult({...failure(),phase}),false);
 for(const extra of [{comparison:null},{tabId:17},{url:'https://www.marriott.com/'},{title:'Page'},{text:'extra'}])assert.equal(validDiscoveryResult({...failure(),...extra}),false);
 assert.ok(validDiscoveryResult({...failure(),source:source==='hyatt'?'marriott':'hyatt'}));
 assert.equal(validDiscoveryResult({...ready,evidence:{...evidence(),controls:[{...evidence().controls[0],label:'person@example.com'}]}}),false);
 assert.equal(validDiscoveryResult({...failure(),outcome:'cleanup-failed',phase:'cleanup'}),false);
 for(const outcome of ['permission-required','network-error','timeout','cancelled','entry-unrecognized','challenge','rate-limited']){
  const result={...failure(),outcome,phase:'initialization'};
  assert.ok(discoveryMatchesRequest(result,request),outcome);
 }
 const empty={...evidence(),controls:[],layout:{...evidence().layout,nativeControls:0,visibleNativeControls:0}};
 assert.ok(validDiscoveryResult({...failure(),outcome:'entry-unrecognized',phase:'inspection',evidence:empty}));
 assert.equal(validDiscoveryResult({...failure(),evidence:evidence()}),false);
});

test(source+': existing-tab evidence cap leaves ordinary discovery behavior intact',()=>{
 let large={...evidence(),scripts:[] as string[]};
 for(let length=900;length<=980;length++){
  large={...evidence(),scripts:Array.from({length:24},(_,i)=>'https://www.'+source+'.com/assets/'+String(i)+'x'.repeat(length)+'.js')};
  if(discoveryBytes(large)>23*1024)break;
 }
 assert.ok(discoveryBytes(large)>23*1024);assert.ok(validDiscoveryEvidence(large,source));
 const ready={...failure(),outcome:'ready',phase:'completed',evidence:large};
 const {inspection:unused,...ordinary}=ready;
 assert.ok(validDiscoveryResult(ordinary));assert.equal(validDiscoveryResult(ready),false);
 assert.equal(validDiscoveryResult({...ready,evidence:{...large,scripts:large.scripts.map(script=>script+'x'.repeat(1024))}}),false);
});

test(source+': existing-tab evidence preserves source-specific public boundaries',()=>{
 const ready=(extra:object)=>({...failure(),outcome:'ready',phase:'completed',evidence:{...evidence(),...extra}});
 assert.equal(validDiscoveryResult(ready({pageText:[{kind:'heading',text:'Find your next stay'}]})),source==='marriott');
 assert.equal(validDiscoveryResult(ready({controls:[{...evidence().controls[0],tag:'element',type:null,role:'combobox'}]})),source==='hyatt');
 assert.equal(validDiscoveryResult(ready({publicFrames:[{kind:'hyatt-src',path:'/booking',id:null,title:'Hotel search',visible:true}]})),source==='hyatt');
 assert.equal(validDiscoveryResult(ready({diagnostics:{omittedControls:{hidden:0,privateType:0,authContext:0,labelExcluded:0},customHosts:[{tag:'hotel-search',openShadow:true,nativeControls:0,genericControls:1}],frames:[]}})),source==='hyatt');
 for(const extra of [{fieldValues:['private']},{publicFrames:[{kind:'hyatt-src',path:'/booking',id:null,title:'Hotel search',visible:true,content:'private'}]},{diagnostics:{omittedControls:{hidden:0,privateType:0,authContext:0,labelExcluded:0},customHosts:[{tag:'hotel-search',openShadow:true,nativeControls:0,genericControls:1,text:'private'}],frames:[]}}])assert.equal(validDiscoveryResult(ready(extra)),false);
});

}
