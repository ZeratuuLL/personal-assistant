/** Optional local observation only; no sink, device access or wire dependency. */
export type AlaskaDateReveal='dates-reveal-refused'|'dates-reveal-pending';
export type AccountObserver = (step:'admission'|'presentation'|'human-wait'|'account-proof'|'search'|'parse'|'cleanup'|'manual-browser'|'manual-workflow-close'|AlaskaDateReveal,phase:'start'|'end',outcome:'started'|'acknowledged'|'completed'|'authenticated'|'signed-out'|'challenge'|'unknown'|'refused'|'cancelled'|'timeout'|'failed',error?:string)=>void;
const manualStages=['permission.check','tab.open','tab.navigate','tab.state','tab.present','tab.close','document.probe','identity.classify','identity.bind','page-run','other-request'] as const;
const manualCauses=['browser-required','close-unconfirmed','disconnected'] as const;
/** Local-only closed label; never a wire result or evidence of browser UI state. */
export function closedManualBrowserFailure(value:unknown):string|undefined {
 if(typeof value!=='string')return undefined;
 const parts=value.split('/');
 return parts.length===2&&(manualStages as readonly string[]).includes(parts[0]!)&&(manualCauses as readonly string[]).includes(parts[1]!)?value:undefined;
}
export function observeAccount(observer:AccountObserver|undefined,...args:Parameters<AccountObserver>):void{try{observer?.(...args);}catch{/* Observation never affects execution. */}}
export async function observeAccountStep<T>(observer:AccountObserver|undefined,step:'presentation'|'human-wait',work:()=>Promise<T>):Promise<T>{
 observeAccount(observer,step,'start','started');
 try{const result=await work();observeAccount(observer,step,'end',step==='presentation'?'acknowledged':'completed');return result;}
 catch(error){observeAccount(observer,step,'end','unknown','unknown');throw error;}
}
