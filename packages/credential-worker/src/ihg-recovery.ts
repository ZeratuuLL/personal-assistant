import {refuseManagedHotelBrowser} from '../../hotel-harness/src/ordinary-only.js';
import type {Page,BrowserContext,Locator} from 'playwright-core';
import {accountBrowserDirectory,accountMatches,establishAccountBinding,newAccountCandidate,readAccountBinding} from '../../flight-harness/src/account-binding.js';
import {launchBrowser,closeBrowser,withWorkingPage,requireCleanSession} from '../../hotel-harness/src/browser.js';
import {homeURL,sessionState} from '../../hotel-harness/src/ihg-session.js';
import {readIhgIdentity,ihgOrigin,ihgIdentityOrigin} from '../../hotel-harness/src/identity.js';
import type {Credential} from './recovery.js';
import type {RecoveryEvent,RecoveryResult} from './outcome.js';

const visible=(locator:Locator)=>locator.filter({visible:true});
const pinned=(page:Page)=>{try{return new URL(page.url()).origin===ihgOrigin;}catch{return false;}};
export async function ihgLoginForm(page:Page):Promise<{username:Locator;password:Locator;submit:Locator}|null>{
  if(!pinned(page))return null;
  const form=visible(page.locator('form#gigya-login-form'));
  if(await form.count()!==1)return null;
  const action=await form.getAttribute('action'),target=await form.getAttribute('target');
  if(target&&target!=='_self'||new URL(action||page.url(),page.url()).origin!==ihgOrigin)return null;
  const username=visible(form.locator('input[name="username"][type="text"]'));
  const password=visible(form.locator('input[name="password"][type="password"]'));
  const submit=visible(form.getByRole('button',{name:/^(sign in|log in)$/i})).and(form.locator('input[type="submit"]'));
  if(await username.count()!==1||await password.count()!==1||await submit.count()!==1||await visible(form.locator('input[type="password"]')).count()!==1)return null;
  if(!/^(sign in|log in)$/i.test((await submit.getAttribute('value')??'').trim())||!await submit.isEnabled())return null;
  return {username,password,submit};
}
async function challenge(page:Page):Promise<boolean>{
  return await visible(page.locator('iframe[title*="captcha" i],iframe[title*="challenge" i],input[autocomplete="one-time-code"]')).count()>0||
    await visible(page.getByText(/^(?:verify your identity|verification required|enter (?:the )?(?:verification|security) code)/i)).count()>0;
}
export async function recoverIhgOnPage(page:Page,credential:Credential,emit:(event:RecoveryEvent)=>void,timeoutMs=35000):Promise<RecoveryResult>{
  let submitted=false,opened=false,loginCode:number|undefined;
  const observe=async(response:import('playwright-core').Response)=>{
    if(response.url().split('?')[0]!==ihgIdentityOrigin+'/accounts.login')return;
    try{const result=await response.json();if(Number.isSafeInteger(result.errorCode))loginCode=result.errorCode;}catch{}
  };
  page.on('response',observe);
  try{
    if(!pinned(page))return 'unknown-page';
    // A reused, fully authenticated bound account needs no password action.
    if(await readIhgIdentity(page)){emit('session-authenticated');return 'authenticated';}
    const deadline=Date.now()+timeoutMs;
    while(Date.now()<deadline){
      if(page.isClosed()||!pinned(page))return 'unknown-page';
      if(await challenge(page)){emit('verification-ready');return 'verification-required';}
      if(await visible(page.getByText(/incorrect (?:email|username|password)|invalid (?:email|username|password)|password (?:is )?incorrect|credentials.*(?:incorrect|invalid)/i)).count()){
        emit('credential-rejected');return 'credential-rejected';
      }
      if(submitted&&loginCode===0&&await readIhgIdentity(page)){emit('session-authenticated');return 'authenticated';}
      if(!submitted){
        const form=await ihgLoginForm(page);
        if(!form&&!opened){
          // Only a navigation control outside every form may open sign-in.
          // A submit button named Sign In must never be clicked before filling.
          const entry=visible(page.getByRole('link',{name:/^sign in(?: \/ join for free)?$/i}).or(page.getByRole('button',{name:/^sign in(?: \/ join for free)?$/i}))).and(page.locator('a:not(form *),button:not(form *)'));
          if(await entry.count()>0){opened=true;await entry.first().click({timeout:10000});emit('ihg-login-entry-clicked');}
        }
        if(form){
          if(!await page.evaluate('typeof window.gigya?.accounts?.login === "function"'))return 'unknown-page';
          emit('form-password-recognized');
          await form.username.fill(credential.username);
          if(!pinned(page)||!await ihgLoginForm(page))return 'unknown-page';
          await form.password.fill(credential.password);
          if(!pinned(page)||!await ihgLoginForm(page)||await challenge(page))return 'verification-required';
          submitted=true;emit('password-form-action');
          await form.submit.click({timeout:10000});emit('password-submitted');
        }
      }
      await new Promise(resolve=>setTimeout(resolve,300));
    }
    emit(submitted?'ihg-login-unconfirmed':'ihg-form-unrecognized');
    return 'unknown-page';
  }catch{emit(submitted?'ihg-login-unconfirmed':'ihg-form-unrecognized');return 'unknown-page';}
  finally{page.off('response',observe);}
}
export async function recoverIhgAccount(directory:string,profile:string,credential:Credential,runtime:{cancelled:()=>boolean;onContext:(c:BrowserContext|undefined)=>void;onEvent:(e:RecoveryEvent)=>void}):Promise<RecoveryResult>{
  refuseManagedHotelBrowser('managed-recovery-disabled');
  const expected=readAccountBinding(directory,'ihg',profile);
  const subdir=expected?.browserSubdir??newAccountCandidate(directory);
  const browser=accountBrowserDirectory(directory,subdir);
  let context:BrowserContext|undefined,identity:string|null=null,closed=false,submitted=false;
  let result:RecoveryResult='failed';
  const emit=(event:RecoveryEvent)=>{if(event==='password-submitted')submitted=true;runtime.onEvent(event);};
  try{
    requireCleanSession(browser);
    context=await launchBrowser(browser,false,true);runtime.onContext(context);context.setDefaultTimeout(5000);
    result=await withWorkingPage(context,async page=>{
      if(runtime.cancelled())return 'failed';
      const response=await page.goto(homeURL,{waitUntil:'domcontentloaded',timeout:30000});
      if(response?.status()!==200)return 'network-error';
      emit('login-page-loaded');
      if(expected){const before=await readIhgIdentity(page);if(before&&!accountMatches(expected,before)){emit('account-mismatch');return 'failed';}}
      const outcome=await recoverIhgOnPage(page,credential,emit);
      if(outcome==='authenticated')identity=await readIhgIdentity(page);
      return outcome;
    });
  }catch{result='failed';}
  finally{
    try{if(context){await closeBrowser(context);closed=true;}}catch{result='failed';}
    runtime.onContext(undefined);
  }
  if(runtime.cancelled()||!closed)return 'failed';
  if(result!=='authenticated'||!identity)return result==='authenticated'?'unknown-page':result;
  if(expected&&!accountMatches(expected,identity)){emit('account-mismatch');return 'failed';}
  if(!expected){
    if(!submitted)return 'unknown-page';
    establishAccountBinding(directory,'ihg',profile,subdir,identity,{passwordSubmitted:submitted,browserClosed:closed});emit('account-bound');
  }
  emit('account-verified');return 'authenticated';
}
