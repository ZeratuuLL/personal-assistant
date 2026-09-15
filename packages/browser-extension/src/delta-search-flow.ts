import {matchesAccount} from './account-protocol.js';
import {AccountTab,AccountTabError,pause,type TabsApi} from './account-tabs.js';
import {airlineIdentity,accountPage,deltaLoginEntryUnavailable,type PageState} from './account-page.js';
import {initialAccountIdentity,runAccountFlow} from './account-flow.js';
import {deltaSearchObserver,deltaSearchForm} from './delta-search-page.js';
import {validDeltaSearchRequest,validDeltaCapture,deltaCaptureMatches,type DeltaSearchRequest,type DeltaSearchResult} from './delta-search-protocol.js';
// The caller cannot supply a script, URL or selector. All website behavior and
// projection belong to this operation. No credentials are accepted here.
export async function performDeltaSearch(request:DeltaSearchRequest,api:TabsApi,signal:AbortSignal,timeout=120000):Promise<DeltaSearchResult> {
 if(!validDeltaSearchRequest(request))return {status:'search-error',reason:'query-mismatch'};
 let tab:AccountTab|undefined,result:DeltaSearchResult={status:'search-error',reason:'capture-missing'};
 try{
  tab=await AccountTab.open(api,'delta',signal,[deltaSearchObserver,airlineIdentity]);const owned=tab;
  const check=await runAccountFlow({action:'check',source:'delta',profile:request.profile,expected:request.expected},{
   observeIdentity:()=>owned.run('MAIN',airlineIdentity,'delta','observe'),
   recoveryEntryUnavailable:()=>owned.run('ISOLATED',deltaLoginEntryUnavailable),
   identity:()=>initialAccountIdentity(owned,'delta',signal),
   page:async action=>{if(action!=='inspect')throw new AccountTabError('contract-unobserved');await owned.ready();return owned.run('ISOLATED',accountPage,'delta','inspect') as Promise<PageState>;},
   beforePassword:async()=>{throw new AccountTabError('contract-unobserved');},wait:()=>pause(400,signal),
  },signal);
  if(check.status!=='authenticated')return {status:'account-required',account:{status:check.status,stage:check.stage,lastPageState:check.lastPageState}};
  await owned.openDeltaSearch(request.query);
  // UI hydration may trail document readiness. Submit once only after the full
  // observed contract matches. Request correlation below also verifies the year.
  const deadline=Date.now()+timeout;let submitted=false;
  const formDeadline=Math.min(deadline,Date.now()+20000);
  while(Date.now()<formDeadline){
   await owned.ready();await owned.run('MAIN',deltaSearchObserver,'delta','install');
   const form=await owned.run('ISOLATED',deltaSearchForm,'submit',request.query);
   if(form==='provider-error')return {status:'search-error',reason:'provider-error'};
   if(form==='submitted'){submitted=true;break;}await pause(400,signal);
  }
  if(!submitted)return {status:'search-error',reason:'form-unrecognized'};
  while(Date.now()<deadline){
   await owned.ready();await owned.run('MAIN',deltaSearchObserver,'delta','install');
   const observation=await owned.run('MAIN',deltaSearchObserver,'delta','read');
   if(observation.state==='captured'){
    if(!validDeltaCapture(observation.data))return {status:'search-error',reason:'invalid-response'};
    if(!deltaCaptureMatches(observation.data,request.query))return {status:'search-error',reason:'query-mismatch'};
    await owned.openHome();const identity=await initialAccountIdentity(owned,'delta',signal);
    if(identity.state!=='authenticated')return {status:'account-required',account:{status:identity.state==='signed-out'?'signed-out':'contract-unobserved',stage:'identity',lastPageState:'unobserved'}};
    if(!await matchesAccount(request.expected,identity.identity))return {status:'account-required',account:{status:'identity-mismatch',stage:'identity',lastPageState:'unobserved'}};
    result={status:'captured',data:observation.data};break;
   }
   if(observation.state!=='watching')return {status:'search-error',reason:observation.state};
   if(await owned.run('ISOLATED',deltaSearchForm,'state',request.query)==='provider-error')return {status:'search-error',reason:'provider-error'};
   await pause(300,signal);
  }
 }catch(error){result={status:'search-error',reason:error instanceof AccountTabError&&['browser-required','cancelled','network-error'].includes(error.reason)?error.reason as 'browser-required'|'cancelled'|'network-error':'capture-missing'};}
 finally{await tab?.close();}
 return result;
}
