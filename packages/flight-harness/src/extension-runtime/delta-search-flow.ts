import {AccountTab,AccountTabError,pause} from './account-tabs.js';
import type {FlightPort} from './port.js';
import type {PageState} from '../../../flight-transport/src/account-protocol.js';
import {airlineIdentity,initialAccountIdentity,runAccountFlow} from './account-flow.js';
import {prepareDeltaSearchForm} from './delta-dom-search-flow.js';
import {deltaFormBudgetMs} from '../page-policy/delta-form.js';
import {validDeltaSearchRequest,validDeltaCapture,deltaCaptureMatches,type DeltaSearchRequest,type DeltaSearchResult} from '../providers/delta/search-protocol.js';
// The caller cannot supply a script, URL or selector. All website behavior and
// projection belong to this operation. No credentials are accepted here.
export async function performDeltaSearch(request:DeltaSearchRequest,port:FlightPort,signal:AbortSignal,timeout=120000):Promise<DeltaSearchResult> {
 if(!validDeltaSearchRequest(request))return {status:'search-error',reason:'query-mismatch'};
 let tab:AccountTab|undefined,result:DeltaSearchResult={status:'search-error',reason:'capture-missing'};
 try{
  tab=await AccountTab.open(port,'delta',signal,['delta-search-observer','airline-identity']);const owned=tab;
  const check=await runAccountFlow({action:'check',source:'delta',profile:request.profile,expected:request.expected},{
   classify:(primary,secondary,identity)=>owned.classify(identity,primary,secondary),
   observeIdentity:()=>airlineIdentity(owned,'delta','observe'),
   recoveryEntryUnavailable:()=>owned.run('delta-login-entry-unavailable'),
   identity:()=>initialAccountIdentity(owned,'delta',signal),
   page:async action=>{if(action!=='inspect')throw new AccountTabError('contract-unobserved');await owned.ready();return owned.run('account-page','delta','inspect') as Promise<PageState>;},
   beforePassword:async()=>{throw new AccountTabError('contract-unobserved');},wait:()=>pause(400,signal),
  },signal);
  if(check.status!=='authenticated')return {status:'account-required',account:{status:check.status,stage:check.stage,lastPageState:check.lastPageState}};
  await owned.openDeltaSearch(request.query);
  // UI hydration may trail document readiness. Submit once only after the full
  // observed contract matches. Request correlation below also verifies the year.
  const deadline=Date.now()+timeout;
  const form=await prepareDeltaSearchForm(owned,request.query,signal,Math.min(deadline,Date.now()+deltaFormBudgetMs),Date.now,()=>owned.run('delta-search-observer','delta','install'));
  if(form==='provider-error')return {status:'search-error',reason:'provider-error'};
  if(form!=='submitted')return {status:'search-error',reason:'form-unrecognized'};
  while(Date.now()<deadline){
   await owned.ready();await owned.run('delta-search-observer','delta','install');
   const observation=await owned.run('delta-search-observer','delta','read');
   if(observation.state==='captured'){
    if(!validDeltaCapture(observation.data))return {status:'search-error',reason:'invalid-response'};
    if(!deltaCaptureMatches(observation.data,request.query))return {status:'search-error',reason:'query-mismatch'};
    await owned.openHome();const identity=await initialAccountIdentity(owned,'delta',signal);
    if(identity.state!=='authenticated')return {status:'account-required',account:{status:identity.state==='signed-out'?'signed-out':'contract-unobserved',stage:'identity',lastPageState:'unobserved'}};
    if(await owned.classify(identity.identity,request.expected)!=='match')return {status:'account-required',account:{status:'identity-mismatch',stage:'identity',lastPageState:'unobserved'}};
    result={status:'captured',data:observation.data};break;
   }
   if(observation.state!=='watching')return {status:'search-error',reason:observation.state};
   const page=await owned.run('delta-form-step',{step:'state'},request.query);
   if(typeof page!=='string'&&page.form==='provider-error')return {status:'search-error',reason:'provider-error'};
   await pause(300,signal);
  }
 }catch(error){result={status:'search-error',reason:error instanceof AccountTabError&&['browser-required','cancelled','network-error'].includes(error.reason)?error.reason as 'browser-required'|'cancelled'|'network-error':'capture-missing'};}
 finally{await tab?.close();}
 return result;
}
