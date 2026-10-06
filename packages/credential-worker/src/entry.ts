import {recoverHiltonExtensionAccount} from './hilton-extension-recovery.js';
import {recoverIhgExtensionAccount} from './ihg-extension-recovery.js';
import {recoverHyattExtensionAccount} from './hyatt-extension-recovery.js';
import {bootstrapHyattExtensionAccount} from './hyatt-extension-bootstrap.js';
import {recoverMarriottExtensionAccount} from './marriott-extension-recovery.js';
import {recoverExtensionAccount} from './extension-recovery.js';
import {recoverRoutedExtensionAccount} from './routed-extension-recovery.js';
import {recoverManagedAccount} from './account-recovery.js';
import {readAlaskaIdentity} from '../../flight-harness/src/providers/alaska-identity.js';
import {chromium, type BrowserContext} from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {recoverySources, validCredential, type Credential} from './recovery.js';
import {writeRecoveryOutcome, type RecoveryEvent, type RecoveryResult,type RoutedRecoveryEvidence} from './outcome.js';
import {parseWorkerArguments,type HyattAccountMode,type RecoveryRoute} from './recovery-route.js';

// Credentials arrive only from the installed native helper's private pipe.
// stdout contains exactly one allowlisted result; exceptions never leave here.
async function run(): Promise<RecoveryResult> {
  const [source, profile, ...extra] = process.argv.slice(2);
  if ((source!=='alaska' && source!=='delta' && source!=='united' && source!=='ihg' && source!=='hilton' && source!=='marriott' && source!=='hyatt') || !profile || !/^[a-z0-9_-]{1,32}$/.test(profile)) return 'failed';
  let route:RecoveryRoute|undefined,hyattAccount:HyattAccountMode|undefined;
  try{({route,hyattAccount}=parseWorkerArguments(source,extra));}catch{return 'failed';}
  const config=recoverySources.alaska;
  const directory=path.join(os.homedir(),'Library','Application Support','Personal Assistant','browser-profiles',source,profile);
  const startedAt=Date.now();
  const events:RecoveryEvent[]=['worker-started'];
  const emit=(event:RecoveryEvent)=>{if(!events.includes(event) && events.length<24)events.push(event);};
  let context:BrowserContext|undefined;
  let credential:Credential|undefined;
  let bytes=Buffer.alloc(0);
  let cancelled=false;
  const controller=new AbortController();
  let bound=false;
  let result:RecoveryResult='failed';
  let routedEvidence:RoutedRecoveryEvidence|undefined=route&&(source==='delta'||source==='united')?{source,route,passwordSubmission:false,cleanup:'confirmed',human:'none',disposition:'unknown-error'}:undefined;
  const close=()=>{cancelled=true;controller.abort();process.stdin.destroy();void context?.close().catch(()=>{});};
  // Hotel recovery's overall bound starts before reading the private credential pipe.
  // Its adapter cancels earlier to leave owned-tab cleanup time within this cap.
  const hiltonDeadline=source==='hilton'||source==='ihg'||source==='hyatt'||source==='marriott'?setTimeout(close,88000):undefined;
  process.once('SIGTERM',close);process.once('SIGINT',close);
  try {
    for await(const part of process.stdin) {
      bytes=Buffer.concat([bytes,Buffer.from(part)]);
      if(bytes.length>32_768)return result;
    }
    const input:unknown=JSON.parse(bytes.toString('utf8'));bytes.fill(0);
    if(!validCredential(input,source))return result;
    credential=input;
    const stat=fs.lstatSync(directory);
    if(!stat.isDirectory() || stat.isSymbolicLink() || stat.uid!==process.getuid?.())return result;
    const binding=JSON.parse(fs.readFileSync(path.join(directory,'.harness-profile.json'),'utf8'));
    if(binding.source!==source || binding.profile!==profile)return result;
    bound=true;
    const launch=(data:string,visible=false)=>chromium.launchPersistentContext(data,{
      executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      headless:!visible,chromiumSandbox:true,
      ignoreDefaultArgs:['--password-store=basic','--use-mock-keychain','about:blank'],
      args:['--restore-last-session'],viewport:{width:1440,height:1000},
    });
    if(source==='hilton'){
      result=await recoverHiltonExtensionAccount(directory,profile,credential,{signal:controller.signal,startedAt,onEvent:emit,onVerificationReady:()=>{clearTimeout(hiltonDeadline);process.stdout.write('verification-ready\n');}});

    } else if(source==='ihg') {
      result=await recoverIhgExtensionAccount(directory,profile,credential,{signal:controller.signal,startedAt,onEvent:emit,onVerificationReady:()=>{clearTimeout(hiltonDeadline);process.stdout.write('verification-ready\n');}});

    } else if(source==='hyatt') {
      // Dispatch only on the explicit mode. Bound recovery refuses a missing
      // binding; bootstrap refuses any existing binding entry.
      result=hyattAccount==='bootstrap'
        ?await bootstrapHyattExtensionAccount(directory,profile,credential,{signal:controller.signal,startedAt,onEvent:emit})
        :await recoverHyattExtensionAccount(directory,profile,credential,{signal:controller.signal,startedAt,onEvent:emit,onVerificationReady:()=>{clearTimeout(hiltonDeadline);process.stdout.write('verification-ready\n');}});

    } else if(source==='marriott') {
      result=await recoverMarriottExtensionAccount(directory,profile,credential,{signal:controller.signal,startedAt,onEvent:emit,onVerificationReady:()=>{clearTimeout(hiltonDeadline);process.stdout.write('verification-ready\n');}});

    } else if(source==='alaska') {
      result=await recoverManagedAccount(directory,source,profile,credential,{launch,onVerificationReady:()=>process.stdout.write('verification-ready\n'),inspectIdentity:readAlaskaIdentity,config,cancelled:()=>cancelled,onContext:value=>{context=value;},onEvent:emit});
    } else {
      if(route){
        // If the routed operation itself throws, no absent event can authorize
        // another password. Its returned receipt must establish safe evidence.
        routedEvidence={source,route,passwordSubmission:'unknown',cleanup:'unknown',human:'none',disposition:'unknown-error'};
        const recovered=await recoverRoutedExtensionAccount(directory,source,profile,credential,controller.signal,route,emit,()=>process.stdout.write('verification-ready\n'));
        result=recovered.result;routedEvidence=recovered.evidence;
      }else result=await recoverExtensionAccount(directory,source,profile,credential,controller.signal,emit,()=>process.stdout.write('verification-ready\n'));
    }
  } catch {result='failed';}
  finally {
    bytes.fill(0);
    if(credential){credential.username='';credential.password='';if('lastName' in credential)credential.lastName='';}
    try {await context?.close();} catch {result='failed';}
    if(cancelled){result='failed';if(routedEvidence)routedEvidence={...routedEvidence,disposition:'cancelled'};}
    if(bound)writeRecoveryOutcome(directory,routedEvidence?{version:2,helperPid:process.ppid,startedAt,result,events,...routedEvidence}:{version:1,helperPid:process.ppid,startedAt,result,events});
    clearTimeout(hiltonDeadline);
    process.off('SIGTERM',close);process.off('SIGINT',close);
  }
  return result;
}
const result=await run();
process.stdout.write(result+'\n');
process.exitCode=result==='authenticated'?0:1;
