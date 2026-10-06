import {hotelAccountProof as proof} from './proof.js';
import {exactKeys} from '../protocol.js';
import {HotelFlowError,HotelTabs,hotelBounded,hotelPause,type HotelBrowserApi,type HotelMessageListener} from './tabs.js';
import type {HiltonInspection} from './page.js';
import {ihgSiteInactiveIdentity} from './ihg-account-page.js';
import {validHotelRequest,type HotelAccountRequest,type HotelAccountResult,type HotelOperationOutcome,type HotelProgress} from './protocol.js';

async function confirmed(request:Extract<HotelAccountRequest,{action:'attach'}>,identity:string,tabs:HotelTabs,deadline:number,notify:(event:HotelProgress)=>void):Promise<boolean>{
 const id=await tabs.open('confirmation',request.nonce);
 const url=tabs.api.runtime.getURL('connect.html')+'?nonce='+request.nonce;
 let documentId:string|undefined;
 let resolveChoice:(choice:boolean)=>void=()=>{};
 const choice=new Promise<boolean>(resolve=>{resolveChoice=resolve;});
 let chosen=false;
 const listener:HotelMessageListener=(message,sender,reply)=>{
  if(chosen||tabs.signal.aborted||sender.id!==tabs.api.runtime.id||sender.tab?.id!==id||sender.url!==url||sender.origin!=='chrome-extension://'+tabs.api.runtime.id||sender.frameId!==0||!sender.documentId)return;
  if(exactKeys(message,['type','nonce'])&&message.type==='hotel-confirmation-ready'&&message.nonce===request.nonce){
   if(documentId&&documentId!==sender.documentId)return;
   documentId=sender.documentId;reply({source:request.source,profile:request.profile,member:'•••• '+(request.source==='ihg'?identity.replace(/[^a-zA-Z0-9_-]/g,'•').slice(-4).padStart(4,'•'):identity.slice(-4))});return;
  }
  if(documentId===sender.documentId&&exactKeys(message,['type','nonce','choice'])&&message.type==='hotel-confirmation-choice'&&message.nonce===request.nonce&&(message.choice==='connect'||message.choice==='cancel')){
   chosen=true;reply({accepted:true});resolveChoice(message.choice==='connect');
  }
 };
 tabs.api.runtime.onMessage.addListener(listener);
 const watching=new AbortController();
 const closed=(async()=>{
  while(!watching.signal.aborted){
   await hotelPause(250,watching.signal);
   if(!await tabs.api.tabs.get(id).catch(()=>undefined))throw new HotelFlowError('cancelled');
  }
  throw new HotelFlowError('cancelled');
 })();
 // Observe rejection even if navigation fails before the race is installed.
 void closed.catch(()=>{});
 try{await tabs.confirmation(id,request.nonce);notify('account-confirmation');return await hotelBounded(Promise.race([choice,closed]),deadline-Date.now(),tabs.signal);}
 finally{watching.abort();tabs.api.runtime.onMessage.removeListener(listener);}
}

export async function performHotelAccount(request:HotelAccountRequest,api:HotelBrowserApi,signal:AbortSignal,notify:(event:HotelProgress)=>void=()=>{}):Promise<HotelOperationOutcome>{
 if(!validHotelRequest(request))return {result:{status:'site-changed'},cleanupComplete:true};
 const controller=new AbortController();let timedOut=false;
 const abort=()=>controller.abort();signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
 const deadline=Date.now()+(request.action==='check'?35000:15*60*1000);
 const timer=setTimeout(()=>{timedOut=true;controller.abort();},deadline-Date.now());
 const tabs=new HotelTabs(api,controller.signal,request.source);
 let result:HotelAccountResult={status:'site-changed'};
 let state:HiltonInspection|undefined;
 try{
  if(request.source==='ihg'&&request.action!=='check')await tabs.initializeInteractivePermission();
  else await tabs.initialize();
  // Only the credential-free check may run beside a stale-generation anchor.
  const root=request.source==='ihg'?await tabs.openIhgAccount(request,request.action==='check'?{staleAnchor:'ephemeral'}:{}):await tabs.open('home');
  let human=false,silentIhgRestoreAttempted=false,silentIhgRestorePending=false;const initialDeadline=Math.min(deadline,Date.now()+20000);
  while(Date.now()<deadline){
   tabs.check();state=await tabs.inspect(root,{human});
   if(state.state==='authenticated'){
    if(request.source==='ihg'&&request.action==='check'&&silentIhgRestorePending){silentIhgRestorePending=false;await tabs.navigate(root,'home');await hotelPause(350,controller.signal);continue;}
    const identity=state.identity;
    const accountProof=await proof(request.action==='attach'?request.salt:request.expected.salt,identity);
    if(request.action==='attach'){
     if(!await confirmed(request,identity,tabs,deadline,notify)){result={status:'cancelled'};break;}
     // Consent does not authorize a different account or an expired session.
     const rechecked=await tabs.inspect(root);
     if(rechecked.state!=='authenticated'){result={status:rechecked.state==='pending'?'site-changed':rechecked.state,...(rechecked.stage?{stage:rechecked.stage}:{})};break;}
     if(rechecked.identity!==identity){result={status:'identity-mismatch'};break;}
     if(request.source==='ihg')await tabs.ensureIhgSessionAnchor(root,{source:'ihg',profile:request.profile,expected:accountProof});
     result={status:'authenticated',proof:accountProof,confirmation:request.nonce};break;
    }
    if(accountProof.identityDigest===request.expected.identityDigest){if(request.source==='ihg')await tabs.ensureIhgSessionAnchor(root,{source:'ihg',profile:request.profile,expected:request.expected});result={status:'authenticated',proof:accountProof,confirmation:null};break;}
    if(request.action==='check'){result={status:'identity-mismatch'};break;}
    // Let the human correct the signed-in account on the owned page.
    if(!human){await tabs.ihgHumanHandoff(root,request);await tabs.show(root);human=true;notify('login-required');}
   }else if(state.state==='signed-out'){
    // v12: a check never clicks Sign In for a different registered SDK account.
    // A human login still completes only with the bound account (see above).
    const sdk=request.source==='ihg'&&request.action==='check'?ihgSiteInactiveIdentity(state):undefined;
    if(sdk!==undefined&&request.action==='check'&&(await proof(request.expected.salt,sdk)).identityDigest!==request.expected.identityDigest){result={status:'identity-mismatch'};break;}
    if(request.action==='check'){
     if(request.source==='ihg'&&!silentIhgRestoreAttempted){silentIhgRestoreAttempted=true;silentIhgRestorePending=true;await tabs.navigate(root,'login');await hotelPause(350,controller.signal);continue;}
     result={status:'signed-out',...(state.stage?{stage:state.stage}:{})};break;
    }
    if(!human){await tabs.ihgHumanHandoff(root,request);await tabs.navigate(root,'login');await tabs.show(root);human=true;notify('login-required');}
   }else if(request.source==='ihg'&&request.action!=='check'&&state.state==='access-denied'&&state.stage==='ihg-human-verification'){
    if(!human){await tabs.ihgHumanHandoff(root,request);await tabs.show(root);human=true;notify('login-required');}
   }else if(state.state!=='pending'){result={status:state.state,...(state.stage?{stage:state.stage}:{})};break;}
   else if(!human&&Date.now()>=initialDeadline){
    // Only current missing-session evidence can prompt an explicitly requested login.
    if(request.action!=='check'&&(state.stage==='native-session-missing'||state.stage==='sdk-missing-login-app')){
     await tabs.navigate(root,'login');await tabs.show(root);human=true;notify('login-required');
    }else{result={status:'site-changed',stage:state.stage};break;}
   }
   await hotelPause(350,controller.signal);
  }
  if(Date.now()>=deadline)result={status:'timeout',...(state?.state==='pending'?{stage:state.stage}:{})};
 }catch(error){
  const status=timedOut?'timeout':error instanceof HotelFlowError?error.reason:'network-error';
  const stage=(error instanceof HotelFlowError?error.stage:undefined)??(status==='timeout'&&state?.state==='pending'?state.stage:undefined);
  result={status,...(stage?{stage}:{})};
 }
 finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
 if(request.source==='hilton'&&(request.action==='manual'||request.action==='check'))result={...result,loginObservation:tabs.loginObservation};
 if(tabs.hasIhgHumanOwnership&&result.status!=='authenticated'){await tabs.retainIhgHuman();return {result,cleanupComplete:false,humanTabRetained:true};}
 const cleanupComplete=await tabs.close();
 return {result:cleanupComplete?result:request.source==='hilton'&&(request.action==='manual'||request.action==='check')?{status:'cleanup-failed',loginObservation:tabs.loginObservation}:{status:'cleanup-failed'},cleanupComplete};
}
