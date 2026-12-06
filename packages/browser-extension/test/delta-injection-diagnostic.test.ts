// Pure fault-injection reproduction. No browsers, profiles, credentials, or network.
// Observed source baseline: 81605e726067bf25e98dee4e26fe2abecd6dee8c.
// All identity, query, tab, document, and container values below are synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {validDeltaDomSearchResult} from '../src/delta-dom-search-protocol.js';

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
