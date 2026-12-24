import test from 'node:test';
import assert from 'node:assert/strict';

test('Chrome injection errors map to their category',async()=>{
 const {nativeInjectionKind}=await import('../../flight-transport/src/injection-diagnostic.js');
 for(const [error,expected] of [[new Error('Invalid documentId: PRIVATE'),'invalid-document'],[new Error('Missing host permission for the tab'),'host-permission'],[new TypeError('PRIVATE'),'script-type'],[new ReferenceError('PRIVATE'),'script-reference'],[{name:'DataCloneError',message:'PRIVATE'},'clone-error'],[null,'native-other'],['PRIVATE','native-other']] as const)assert.equal(nativeInjectionKind(error),expected);
});
