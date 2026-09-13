import fs from 'node:fs';
import path from 'node:path';
import type {BrowserContext,Page} from 'playwright-core';
import {accountBrowserDirectory, accountMatches, establishAccountBinding, newAccountCandidate, readAccountBinding} from '../../flight-harness/src/account-binding.js';
import {recoverOnPage,type Credential,type RecoverySource} from './recovery.js';
import type {RecoveryEvent,RecoveryResult} from './outcome.js';

export interface AccountRecoveryRuntime {
  launch:(directory:string,visible?:boolean)=>Promise<BrowserContext>;
  onVerificationReady?:()=>void;
  inspectIdentity:(page:Page)=>Promise<string|null>;
  config:RecoverySource;
  cancelled:()=>boolean;
  onContext?:(context:BrowserContext|undefined)=>void;
  onEvent:(event:RecoveryEvent)=>void;
}
// Native caller holds the source/profile flock throughout. No credentials, raw
// identities, URLs or exceptions enter outcomes. Fixtures inject only library seams.
export async function recoverManagedAccount(directory:string,source:'alaska',profile:string,credential:Credential,
  runtime:AccountRecoveryRuntime):Promise<RecoveryResult> {
  const expected=readAccountBinding(directory,source,profile);
  let candidate=!expected;
  let passwordSubmitted=false,passwordAttempted=false;
  const emit=(event:RecoveryEvent)=>{if(event==='password-form-action'||event==='password-submitted')passwordAttempted=true;if(event==='password-submitted')passwordSubmitted=true;runtime.onEvent(event);};
  for(let attempt=0;attempt<2;attempt++) {
    const subdir=candidate?newAccountCandidate(directory):expected!.browserSubdir;
    let context:BrowserContext|undefined;
    let identity:string|null= null;
    let result:RecoveryResult='failed';
    let closed=false;
    let humanHandoff=false;
    // A pre-password challenge may be completed in the same candidate. There is
    // only one visible relaunch; a submitted password is never tried again.
    for(let visible=false;;visible=true) {
    closed=false;
    try {
      context=await runtime.launch(accountBrowserDirectory(directory,subdir),visible);runtime.onContext?.(context);
      if(runtime.cancelled())return 'failed';
      context.setDefaultTimeout(5000);
      const page=await context.newPage();const pages=new Set([page]);page.on('popup',p=>pages.add(p));
      try {
        const response=await page.goto(runtime.config.loginUrl,{waitUntil:'domcontentloaded',timeout:30_000}).catch(()=>null);
        if(!response||response.status()>=400)result='network-error';
        else {
          emit('login-page-loaded');
          result=await recoverOnPage(page,credential,45_000,{source:runtime.config,onEvent:emit,waitForVerification:visible,onVerificationReady:visible&&runtime.onVerificationReady?()=>{runtime.onVerificationReady!();humanHandoff=true;}:undefined});
          if(result==='authenticated') {
            identity=await runtime.inspectIdentity(page);
            if(!identity)result='unknown-page';
          }
        }
      } finally {for(const owned of pages)await owned.close().catch(()=>{});}
    } catch(error) {
      result=error&&typeof error==='object'&&'code' in error&&error.code==='NETWORK_ERROR'?'network-error':'failed';
    } finally {
      try {await context?.close();closed=Boolean(context);}catch{result='failed';}
      runtime.onContext?.(undefined);
    }
    if(runtime.cancelled()||!closed)return 'failed';
    if(!visible&&result==='verification-required'&&!passwordAttempted&&runtime.onVerificationReady)continue;
    break;
    }
    if(result!=='authenticated'||!identity)return result;
    if(expected&&!accountMatches(expected,identity)) {
      emit('account-mismatch');
      // A wrong reused session may be replaced once in a fresh owned context.
      // A wrong account after password submission is terminal, never another attempt.
      if(!candidate&&!passwordAttempted&&!humanHandoff){candidate=true;continue;}
      return 'failed';
    }
    if(candidate) {
      if(!passwordSubmitted&&!humanHandoff)return 'failed';
      establishAccountBinding(directory,source,profile,subdir,identity,{passwordSubmitted,browserClosed:closed,humanEnrollment:{freshCandidate:candidate,handoffRequested:humanHandoff}},expected);
      emit('account-bound');
    }
    if(humanHandoff&&!passwordSubmitted)emit('manual-login-completed');
    emit('account-verified');
    fs.rmSync(path.join(directory,'.flight-cache'),{recursive:true,force:true});
    return 'authenticated';
  }
  return 'failed';
}
