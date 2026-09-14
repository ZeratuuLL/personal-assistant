// Pure fault-injection reproduction. No browsers, profiles, credentials, or network.
// Observed source baseline: 81605e726067bf25e98dee4e26fe2abecd6dee8c.
// All identity, query, tab, document, and container values below are synthetic.
// This reproduces diagnostic ambiguity; it does not establish a native Firefox cause.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {performDeltaDomSearch} from '../src/delta-dom-search-flow.js';
import {firefoxAccountApi,type FirefoxBrowser} from '../src/firefox-tabs.js';
import {validDeltaDomSearchResult,type DeltaDomSearchRequest} from '../src/delta-dom-search-protocol.js';

const identity='SYNTHETIC_DIAGNOSTIC_ACCOUNT',salt='a'.repeat(64);
const request:DeltaDomSearchRequest={action:'delta-dom-search',source:'delta',profile:'synthetic',expected:{salt,identityDigest:createHash('sha256').update(salt+'\0'+identity).digest('hex')},query:{origin:'SEA',destination:'SFO',depart:'2027-01-19',returnDate:null,outboundFlight:null,outboundFare:null}};
const modes=['ready-missing-document','ready-invalid-result','observer-native-rejected','observer-native-error','observer-empty-results','observer-undefined-result','observer-document-mismatch','page-rejected-before-action','page-undefined-after-action'] as const;

for(const mode of modes)test(`Delta injection diagnostics: ${mode}`,async()=>{
 let url='about:blank',doc=0,submitted=false,removed=0,pageDispatches=0,syntheticEffects=0;
 const browser={
  permissions:{contains:async()=>true},
  contextualIdentities:{query:async({name}:{name:string})=>[{name,cookieStoreId:'firefox-container-1'}],create:async()=>{throw Error('Unexpected creation');}},
  windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>({}),create:async()=>{throw Error('Unexpected window');}},
  tabs:{create:async()=>({id:2}),update:async(_id:number,o:{url?:string})=>{if(o.url){url=o.url;doc++;}return{id:2};},get:async()=>({id:2,url}),remove:async()=>{removed++;},query:async()=>[]},
  scripting:{executeScript:async (o:any)=>{
   const documentId='synthetic-'+doc;
   if(!o.target.documentIds){
    if(submitted&&mode==='ready-missing-document')return[{result:'ready'}];
    if(submitted&&mode==='ready-invalid-result')return[{documentId,result:'invalid'}];
    return[{documentId,result:'ready'}];
   }
   if(o.func.name==='airlineIdentity')return[{documentId,result:{state:'authenticated',identity}}];
   if(o.func.name==='deltaSearchForm'){submitted=true;return[{documentId,result:'submitted'}];}
   if(o.func.name==='deltaResultsLocation')return[{documentId,result:'ready'}];
   if(o.func.name==='deltaSearchObserver'){
    if(submitted&&o.args[1]==='read'){
     if(mode==='observer-native-rejected')throw Error('SYNTHETIC_NATIVE_FAILURE');
     if(mode==='observer-native-error')return[{documentId,error:Error('SYNTHETIC_PAGE_FAILURE')}];
     if(mode==='observer-empty-results')return[];
     if(mode==='observer-undefined-result')return[{documentId}];
     if(mode==='observer-document-mismatch')return[{documentId:'synthetic-replaced',result:{state:'watching'}}];
    }
    return[{documentId,result:{state:'watching'}}];
   }
   assert.equal(o.func.name,'deltaDomSearchPage');assert.equal(o.args[0],'open-filter');pageDispatches++;
   if(mode==='page-rejected-before-action')throw Error('SYNTHETIC_NOT_EXECUTED');
   if(mode==='page-undefined-after-action'){syntheticEffects++;return[{documentId}];}
   throw Error('Unexpected fixture operation');
  }},
 };
 const api=await firefoxAccountApi(browser as unknown as FirefoxBrowser,'delta','synthetic');
 const result=await performDeltaDomSearch(request,api,new AbortController().signal,1,true);
 assert.equal(validDeltaDomSearchResult(result),true);assert.ok(result.status==='search-error');assert.ok(result.timings);
 const action=mode.startsWith('ready-')?'results-gate':'open-filter';
 assert.equal(result.reason,`execution-${action}-injection-failed`);
 assert.deepEqual(result.timings.map(t=>t.stage),['account-before','search-navigation','form-ready']);
 assert.equal(removed,1);assert.equal(api.cleanupComplete(),true);
 assert.equal(pageDispatches,mode.startsWith('page-')?1:0);
 assert.equal(syntheticEffects,mode==='page-undefined-after-action'?1:0);
 const substep=mode.startsWith('ready-')?'ready':mode.startsWith('observer-')?'observer-read':'page-action';
 const kinds={'ready-missing-document':'missing-document','ready-invalid-result':'invalid-readiness','observer-native-rejected':'native-rejected','observer-native-error':'native-error','observer-empty-results':'empty-results','observer-undefined-result':'missing-result','observer-document-mismatch':'document-mismatch','page-rejected-before-action':'native-rejected','page-undefined-after-action':'missing-result'} as const;
 assert.deepEqual(result.injection,{phase:'outbound',action,substep,point:substep==='ready'?'readiness':'run',kind:kinds[mode],native:kinds[mode].startsWith('native-')?'native-other':'none',actionEffect:substep==='page-action'?'unknown':'not-attempted'});
 assert.doesNotMatch(JSON.stringify(result),/SYNTHETIC_NATIVE_FAILURE|SYNTHETIC_PAGE_FAILURE|SYNTHETIC_NOT_EXECUTED|synthetic-replaced/);
});

test('native exception classification returns closed categories without retaining error data',async()=>{
 const {nativeInjectionKind}=await import('../src/injection-diagnostic.js');
 for(const [error,expected] of [[new Error('Invalid documentId: PRIVATE'),'invalid-document'],[new Error('Missing host permission for the tab'),'host-permission'],[new TypeError('PRIVATE'),'script-type'],[new ReferenceError('PRIVATE'),'script-reference'],[{name:'DataCloneError',message:'PRIVATE'},'clone-error'],[null,'native-other'],['PRIVATE','native-other'],[{get name(){throw Error('PRIVATE');}},'native-other']] as const)assert.equal(nativeInjectionKind(error),expected);
});

test('injection metadata is exact, paired to its action and truthful about unknown page effects',async()=>{
 const {validDeltaInjectionDiagnostic}=await import('../src/delta-dom-search-protocol.js');
 const injection={phase:'outbound',action:'open-filter',substep:'observer-read',point:'run',kind:'native-error',native:'script-type',actionEffect:'not-attempted'};
 const result={status:'search-error',reason:'execution-open-filter-injection-failed',injection};
 for(const key of Object.keys(injection))for(const value of [[injection[key as keyof typeof injection]],[[injection[key as keyof typeof injection]]]])assert.equal(validDeltaInjectionDiagnostic({...injection,[key]:value}),false);
 assert.equal(validDeltaDomSearchResult(result),true);
 assert.equal(validDeltaDomSearchResult({...result,reason:'execution-state-injection-failed'}),false);
 assert.equal(validDeltaDomSearchResult({...result,reason:'query-mismatch'}),false);
 for(const invalid of [{...injection,message:'PRIVATE'},...Object.keys(injection).map(key=>({...injection,[key]:'PRIVATE'})),{...injection,substep:'page-action'},{...injection,kind:'document-mismatch'}, {...injection,actionEffect:'confirmed'}])assert.equal(validDeltaInjectionDiagnostic(invalid),false);
 assert.equal(validDeltaDomSearchResult({...result,injection:{...injection,substep:'page-action',actionEffect:'unknown'}}),true);
});
