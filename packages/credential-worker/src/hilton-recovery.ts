import {refuseManagedHotelBrowser} from '../../hotel-harness/src/ordinary-only.js';
import {HotelError} from '../../hotel-harness/src/errors.js';
import type {Page,BrowserContext,Locator,Response} from 'playwright-core';
import {accountBrowserDirectory,accountMatches,establishAccountBinding,newAccountCandidate,readAccountBinding} from '../../flight-harness/src/account-binding.js';
import {launchBrowser,closeBrowser,withWorkingPage,requireCleanSession} from '../../hotel-harness/src/browser.js';
import {hiltonLoginURL,onHilton,readHiltonIdentity,checkHiltonAccess} from '../../hotel-harness/src/hilton-session.js';
import type {Credential} from './recovery.js';
import type {RecoveryEvent,RecoveryResult} from './outcome.js';
const visible=(l:Locator)=>l.filter({visible:true});
export async function hiltonLoginForm(page:Page):Promise<{username:Locator;password:Locator;submit:Locator}|null>{
 if(!onHilton(page)||new URL(page.url()).pathname!=='/en/hilton-honors/login/')return null;
 const form=visible(page.locator('form')).filter({has:page.locator('input[name=username][type=text]')});
 if(await form.count()!==1)return null;
 const action=await form.getAttribute('action'),target=await form.getAttribute('target');
 if(target&&target!=='_self'||new URL(action||page.url(),page.url()).origin!==new URL(hiltonLoginURL).origin)return null;
 const username=visible(form.locator('input[name=username][type=text]')),password=visible(form.locator('input[name=password][type=password]'));
 const submit=visible(form.getByRole('button',{name:'Sign In',exact:true})).and(form.locator('button[type=submit]'));
 if(await username.count()!==1||await password.count()!==1||await submit.count()!==1||await visible(form.locator('input[type=password]')).count()!==1||!await submit.isEnabled())return null;
 const overrideAction=await submit.getAttribute('formaction'),overrideTarget=await submit.getAttribute('formtarget');
 if(overrideTarget&&overrideTarget!=='_self'||overrideAction&&new URL(overrideAction,page.url()).origin!==new URL(hiltonLoginURL).origin)return null;
 return {username,password,submit};
}
async function verification(page:Page):Promise<boolean>{
 return await visible(page.locator('input[autocomplete=one-time-code],iframe[title*="challenge" i],iframe[title*="captcha" i]')).count()>0||
 await visible(page.getByText(/^(?:enter (?:your |the )?(?:verification|security) code|verify your identity|security check)/i)).count()>0;
}
export async function recoverHiltonOnPage(page:Page,credential:Credential,emit:(event:RecoveryEvent)=>void,timeoutMs=35000):Promise<{result:RecoveryResult;acceptedIdentity?:string}>{
 let submitted=false,confirmedNavigation=false,acceptedIdentity:string|undefined,status:string|undefined,rejected=false,denied=false;
 const observe=async(r:Response)=>{
  const u=new URL(r.url());if(!submitted||u.origin!=='https://www.hilton.com'||!/^\/en\/auth2\/api\/guest\/login\/[^/]+\/$/.test(u.pathname)||r.request().method()!=='POST')return;
  if(r.status()===403||r.status()===429){denied=true;return;}
  try{const v=await r.json();denied=Array.isArray(v.errors)&&v.errors.some((e:any)=>['403','429'].includes(String(e.extensions?.code)));
   if(v.status==='CONTINUE')emit('hotel-login-accepted');
   status=typeof v.status==='string'?v.status:undefined;
   if(v.status==='CONTINUE'&&/^[0-9]{4,32}$/.test(String(v.data?.userInfo?.hhonorsNumber??'')))acceptedIdentity=String(v.data.userInfo.hhonorsNumber);
   // Do not infer rejection from generic system/edge errors.
   rejected=typeof v.error?.status==='string'&&/^(?:invalid_credentials|invalid_password|incorrect_password|invalid_login)$/.test(v.error.status);
  }catch{}
 };
 page.on('response',observe);
 try{
  const deadline=Date.now()+timeoutMs;
  while(Date.now()<deadline){
   if(page.isClosed()||!onHilton(page))return {result:'unknown-page'};
   await checkHiltonAccess(page);
   if(denied){emit('hotel-access-denied');return {result:'network-error'};}
   if(status==='CHALLENGE'||status==='SOL'||await verification(page)){emit('verification-ready');return {result:'verification-required'};}
   if(rejected){emit('credential-rejected');return {result:'credential-rejected'};}
   if(submitted&&acceptedIdentity){
    if(!confirmedNavigation){
     // Reopen the observed login entry once to initialize the SDK from the
     // accepted session rather than its pre-submission cached guest promise.
     // This never resubmits the password.
     confirmedNavigation=true;
     const confirmed=await page.goto(hiltonLoginURL,{waitUntil:'domcontentloaded',timeout:15000});
     if(confirmed?.status()!==200)return {result:'network-error'};
    }
    const identity=await readHiltonIdentity(page);
    if(identity===acceptedIdentity){emit('session-authenticated');return {result:'authenticated',acceptedIdentity};}
   }
   if(!submitted){
    if(await readHiltonIdentity(page)){emit('session-authenticated');return {result:'authenticated'};}
    const form=await hiltonLoginForm(page);
    if(form){
     emit('form-password-recognized');await form.username.fill(credential.username);
     if(!await hiltonLoginForm(page))return {result:'unknown-page'};
     await form.password.fill(credential.password);
     if(!await hiltonLoginForm(page)||await verification(page))return {result:'verification-required'};
     submitted=true;emit('password-form-action');await form.submit.click({timeout:10000});emit('password-submitted');
    }
   }
   await new Promise(r=>setTimeout(r,300));
  }
  emit(submitted?'hotel-login-unconfirmed':'hotel-form-unrecognized');return {result:'unknown-page'};
 }catch(error){if(error instanceof HotelError&&error.code==='ACCESS_DENIED'){emit('hotel-access-denied');return {result:'network-error'};}emit(submitted?'hotel-login-unconfirmed':'hotel-form-unrecognized');return {result:'unknown-page'};}finally{page.off('response',observe);}
}
export async function recoverHiltonAccount(directory:string,profile:string,credential:Credential,runtime:{cancelled:()=>boolean;onContext:(c:BrowserContext|undefined)=>void;onEvent:(e:RecoveryEvent)=>void}):Promise<RecoveryResult>{
  refuseManagedHotelBrowser('managed-recovery-disabled');
 const expected=readAccountBinding(directory,'hilton',profile),subdir=expected?.browserSubdir??newAccountCandidate(directory),browser=accountBrowserDirectory(directory,subdir);
 let context:BrowserContext|undefined,identity:string|null=null,closed=false,submitted=false;
 let result:RecoveryResult='failed';
 const emit=(e:RecoveryEvent)=>{if(e==='password-submitted')submitted=true;runtime.onEvent(e);};
 try{
  requireCleanSession(browser);context=await launchBrowser(browser,false,true);runtime.onContext(context);context.setDefaultTimeout(5000);
  result=await withWorkingPage(context,async page=>{
   if(runtime.cancelled())return 'failed';
   const response=await page.goto(hiltonLoginURL,{waitUntil:'domcontentloaded',timeout:30000});
   if(response?.status()!==200){if([403,429].includes(response?.status()??0))emit('hotel-access-denied');return 'network-error';}emit('login-page-loaded');
   const existing=await readHiltonIdentity(page);
   if(existing){if(!expected)return 'unknown-page';if(!accountMatches(expected,existing)){emit('account-mismatch');return 'failed';}identity=existing;emit('session-authenticated');return 'authenticated';}
   const recovered=await recoverHiltonOnPage(page,credential,emit);
   if(recovered.result==='authenticated')identity=await readHiltonIdentity(page);
   return recovered.result;
  });
 }catch{result='failed';}finally{try{if(context){await closeBrowser(context);closed=true;}}catch{result='failed';}runtime.onContext(undefined);}
 if(runtime.cancelled()||!closed)return 'failed';
 if(result!=='authenticated'||!identity)return result==='authenticated'?'unknown-page':result;
 if(expected&&!accountMatches(expected,identity)){emit('account-mismatch');return 'failed';}
 if(!expected){if(!submitted)return 'unknown-page';establishAccountBinding(directory,'hilton',profile,subdir,identity,{passwordSubmitted:submitted,browserClosed:true});emit('account-bound');}
 emit('account-verified');return 'authenticated';
}
