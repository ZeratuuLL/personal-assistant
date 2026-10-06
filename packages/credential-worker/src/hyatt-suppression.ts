import {createHash} from 'node:crypto';
import {exactKeys} from '../../browser-extension/src/protocol.js';
import type {AccountProof} from '../../browser-extension/src/account-protocol.js';

export interface HyattSuppressionScope {source:'hyatt';profile:string;transport:{source:'hilton';profile:string;extensionId:string}}
export type HyattSuppressionIdentity=HyattSuppressionScope|(HyattSuppressionScope&AccountProof);
interface MarkerBase extends HyattSuppressionScope {version:1;reason:'password-effect-unknown';createdAt:number}
export type HyattSuppressionMarker=(MarkerBase&{scope:'unbound'})|(MarkerBase&{scope:'bound';bindingFingerprint:string});
const fingerprint=(binding:HyattSuppressionScope&AccountProof)=>createHash('sha256').update([binding.source,binding.profile,binding.transport.source,binding.transport.profile,binding.transport.extensionId,binding.salt,binding.identityDigest].join('\0')).digest('hex');
export function hyattSuppressionMarker(identity:HyattSuppressionIdentity):HyattSuppressionMarker {
 const base={version:1 as const,source:'hyatt' as const,profile:identity.profile,transport:identity.transport,reason:'password-effect-unknown' as const,createdAt:Date.now()};
 return 'salt' in identity?{...base,scope:'bound',bindingFingerprint:fingerprint(identity)}:{...base,scope:'unbound'};
}
export function hyattSuppressionMatches(value:unknown,identity:HyattSuppressionIdentity):boolean {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;const v=value as Record<string,unknown>;
 // Preserve previously armed exact bound markers: upgrading never erases replay
 // protection. All newly written records carry an explicit scope.
 const legacy=!Object.hasOwn(v,'scope'),bound=legacy||v.scope==='bound';
 if(!exactKeys(v,['version','source','profile','transport','reason','createdAt',...(legacy?[]:['scope']),...(bound?['bindingFingerprint']:[])])||(!legacy&&v.scope!=='bound'&&v.scope!=='unbound'))return false;
 if(v.version!==1||v.source!=='hyatt'||v.profile!==identity.profile||!exactKeys(v.transport,['source','profile','extensionId'])||v.transport.source!==identity.transport.source||v.transport.profile!==identity.transport.profile||v.transport.extensionId!==identity.transport.extensionId||v.reason!=='password-effect-unknown'||!Number.isSafeInteger(v.createdAt)||Number(v.createdAt)<=0)return false;
 // Unbound attempts remain suppressive after manual sign-in and first binding.
 return !bound||'salt' in identity&&v.bindingFingerprint===fingerprint(identity);
}
