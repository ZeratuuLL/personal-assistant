// Safe structural diagnostics only. Never retain native exception text or IDs.
export const injectionPoints=['readiness','initializer','run'] as const;
export const injectionKinds=['native-rejected','native-error','empty-results','multiple-results','missing-document','missing-result','document-mismatch','invalid-readiness','deadline'] as const;
export const injectionNativeKinds=['none','invalid-document','host-permission','script-reference','script-type','clone-error','native-other'] as const;
export interface InjectionFailure {
 point?:typeof injectionPoints[number];
 kind:typeof injectionKinds[number];
 native:typeof injectionNativeKinds[number];
}
export function nativeInjectionKind(error:unknown):InjectionFailure['native'] {
 // Exception class only: an API-level TypeError does not prove script execution.
 try {
  const value=error as {name?:unknown;message?:unknown}|null;
  const name=value?.name;
  if(name==='ReferenceError')return 'script-reference';
  if(name==='TypeError')return 'script-type';
  if(name==='DataCloneError')return 'clone-error';
  const message=typeof error==='string'?error:value?.message;
  if(typeof message==='string'&&message.length<=1024){
   if(message.startsWith('Invalid documentId:'))return 'invalid-document';
   if(message==='Missing host permission for the tab'||message==='Missing host permission for the tab or frames')return 'host-permission';
  }
 }catch{/* Exotic thrown values may have throwing property accessors. */}
 return 'native-other';
}
