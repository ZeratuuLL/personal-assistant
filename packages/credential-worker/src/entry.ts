import {recoverSealedHotel} from './hotel-credential-channel/native-recovery.js';
import {runHotelPairingMode} from './hotel-credential-channel/pairing-mode.js';
import {recoverExtensionAccount} from './extension-recovery.js';
import {recoverRoutedExtensionAccount} from './routed-extension-recovery.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {validCredential, type Credential} from './recovery.js';
import {writeRecoveryOutcome, type RecoveryEvent, type RecoveryResult,type RoutedRecoveryEvidence} from './outcome.js';
import {parseRecoveryRoute,type RecoveryRoute} from './recovery-route.js';

// Credentials arrive only from the installed native helper's private pipe.
// stdout contains exactly one allowlisted result; exceptions never leave here.
async function run(): Promise<RecoveryResult> {
  const [source, profile, ...extra] = process.argv.slice(2);
  if ((source!=='alaska' && source!=='delta' && source!=='united' && source!=='ihg' && source!=='hilton' && source!=='marriott') || !profile || profile.length>32 || !/^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/.test(profile)) return 'failed';
  let route:RecoveryRoute|undefined;
  try{route=parseRecoveryRoute(source,extra);}catch{return 'failed';}
  const directory=path.join(os.homedir(),'Library','Application Support','Personal Assistant','browser-profiles',source,profile);
  const startedAt=Date.now();
  const events:RecoveryEvent[]=['worker-started'];
  const emit=(event:RecoveryEvent)=>{if(!events.includes(event) && events.length<24)events.push(event);};
  let credential:Credential|undefined;
  let bytes=Buffer.alloc(0);
  let cancelled=false;
  const controller=new AbortController();
  let bound=false;
  let result:RecoveryResult='failed';
  let routedEvidence:RoutedRecoveryEvidence|undefined=route&&(source==='alaska'||source==='delta'||source==='united')?{source,route,passwordSubmission:false,cleanup:'confirmed',human:'none',disposition:'unknown-error'}:undefined;
  const close=()=>{cancelled=true;controller.abort();process.stdin.destroy();};
  // Hotel recovery's overall bound starts before reading the private credential pipe.
  // Its adapter cancels earlier to leave owned-tab cleanup time within this cap.
  const hiltonDeadline=source==='hilton'||source==='ihg'||source==='marriott'?setTimeout(close,88000):undefined;
  process.once('SIGTERM',close);process.once('SIGINT',close);
  try {
    for await(const part of process.stdin) {
      bytes=Buffer.concat([bytes,Buffer.from(part)]);
      if(bytes.length>32_768)return result;
    }
    const input:unknown=JSON.parse(bytes.toString('utf8'));bytes.fill(0);
    if(!validCredential(input))return result;
    credential=input;
    const stat=fs.lstatSync(directory);
    if(!stat.isDirectory() || stat.isSymbolicLink() || stat.uid!==process.getuid?.())return result;
    const binding=JSON.parse(fs.readFileSync(path.join(directory,'.harness-profile.json'),'utf8'));
    if(binding.source!==source || binding.profile!==profile)return result;
    bound=true;
    if(source==='hilton'||source==='ihg'||source==='marriott'){
      result=await recoverSealedHotel(directory,source,profile,credential,controller.signal,step=>emit(`hotel-sealed-${step}`));
    } else {
      // Alaska always has its implied route, so it is recovered in the everyday
      // Chrome like the others. This worker starts no browser of its own for it.
      if(route){
        // If the routed operation itself throws, no absent event can authorize
        // another password. Its returned receipt must establish safe evidence.
        routedEvidence={source,route,passwordSubmission:'unknown',cleanup:'unknown',human:'none',disposition:'unknown-error'};
        const recovered=await recoverRoutedExtensionAccount(directory,source,profile,credential,controller.signal,route,emit,()=>process.stdout.write('verification-ready\n'));
        result=recovered.result;routedEvidence=recovered.evidence;
      }else if(source==='alaska')result='failed';
      else result=await recoverExtensionAccount(directory,source,profile,credential,controller.signal,emit,()=>process.stdout.write('verification-ready\n'));
    }
  } catch {result='failed';}
  finally {
    bytes.fill(0);
    if(credential){credential.username='';credential.password='';}
    if(cancelled){result='failed';if(routedEvidence)routedEvidence={...routedEvidence,disposition:'cancelled'};}
    if(bound)writeRecoveryOutcome(directory,routedEvidence?{version:2,helperPid:process.ppid,startedAt,result,events,...routedEvidence}:{version:1,helperPid:process.ppid,startedAt,result,events});
    clearTimeout(hiltonDeadline);
    process.off('SIGTERM',close);process.off('SIGINT',close);
  }
  return result;
}
if (process.argv.length === 3 && process.argv[2] === '--hotel-pairing') {
  await runHotelPairingMode();
} else {
  const result=await run();
  process.stdout.write(result+'\n');
  process.exitCode=result==='authenticated'?0:1;
}
