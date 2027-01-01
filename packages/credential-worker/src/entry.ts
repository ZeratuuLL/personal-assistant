import {recoverSealedHotel} from './hotel-credential-channel/native-recovery.js';
import {runHotelPairingMode,runPasswordPairingMode} from './hotel-credential-channel/pairing-mode.js';
import {recoverExtensionAccount} from './extension-recovery.js';
import {recoverRoutedExtensionAccount} from './routed-extension-recovery.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {validCredential, type Credential} from './recovery.js';

import {writeRecoveryOutcome, type RecoveryEvent, type RecoveryResult,type RoutedRecoveryEvidence} from './outcome.js';
import {parsePreparedSelector,parseRecoveryInstallation,parseRecoveryRoute,type RecoveryRoute} from './recovery-route.js';
import {readInstallationConnection,type InstallationTarget} from '../../browser-extension/src/installation-target.js';
import {preflightFlightInstallation,flightAdmissionGuard} from '../../flight-harness/src/installation-preflight.js';
import {withFlightInstallation} from '../../flight-harness/src/installation.js';

// Credentials arrive only from the installed native helper's private pipe.
// stdout contains exactly one allowlisted result; exceptions never leave here.
async function run(): Promise<RecoveryResult> {
  const [source, profile, ...extra] = process.argv.slice(2);
  if ((source!=='alaska' && source!=='delta' && source!=='united' && source!=='ihg' && source!=='hilton' && source!=='marriott') || !profile || profile.length>32 || !/^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/.test(profile)) return 'failed';
  let route:RecoveryRoute|undefined;
  let target:InstallationTarget,initialConnection:string|undefined,prepared=false;
  try{
    // The accessor passes the pinned route; it is never inferred from files.
    const selector=parsePreparedSelector(extra);prepared=selector.prepared;
    const parsed=parseRecoveryInstallation(source,selector.args);target=parsed.target;
    if(prepared&&target.kind!=='joint')return 'failed';
    route=prepared?undefined:parseRecoveryRoute(source,parsed.args);
    if(prepared&&parsed.args.length)return 'failed';
    // The prepared dispatch names its own route, whose checks follow its claim below.
    if(target.kind==='joint'&&!prepared)initialConnection=JSON.stringify(readInstallationConnection(target));
  }catch{return 'failed';}
  const directory=path.join(os.homedir(),'Library','Application Support','Personal Assistant','browser-profiles',source,profile);
  // The flight branch proves completed account admission before consuming its
  // private credential pipe, independently of the invoking adapter.
  let flightAdmission:ReturnType<typeof preflightFlightInstallation>|undefined;
  try{if(!prepared&&target.kind==='joint'&&(source==='alaska'||source==='delta'||source==='united'))flightAdmission=preflightFlightInstallation(target,directory,source,profile);}catch{return 'failed';}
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
  const readCredential=async():Promise<Credential|undefined>=>{
    for await(const part of process.stdin) {
      bytes=Buffer.concat([bytes,Buffer.from(part)]);
      if(bytes.length>32_768)return undefined;
    }
    const input:unknown=JSON.parse(bytes.toString('utf8'));bytes.fill(0);
    return validCredential(input)?input:undefined;
  };
  const ownedProfile=()=>{
    const stat=fs.lstatSync(directory);
    if(!stat.isDirectory() || stat.isSymbolicLink() || stat.uid!==process.getuid?.())return false;
    const binding=JSON.parse(fs.readFileSync(path.join(directory,'.harness-profile.json'),'utf8'));
    return binding.source===source && binding.profile===profile;
  };
  try {
    // The prepared route (browser-primitives build): the dispatch is claimed and authorized, and
    // the extension has offered a key for it, before the secret is read from the private pipe.
    if(prepared){
      if(!ownedProfile())return result;
      // The receipt carries this route's mechanical evidence; the legacy routed outcome does not apply.
      routedEvidence=undefined;bound=true;
      // Loaded only on this route: its transports are not part of the legacy routes' start-up.
      const [{recoverPrepared},{preparedConnect}]=await Promise.all([import('./prepared-recovery/recovery.js'),import('./prepared-recovery/transport.js')]);
      const net=preparedConnect(directory,target,()=>startedAt+85_000);
      // The browser extension's route proves its installation, and an airline's account association
      // there, after the claim. A failure leaves no receipt and no outcome. The password route
      // reads none of it (preparedConnect has its checks).
      const admitBrowserRoute=()=>{
        try{
          const connection=JSON.stringify(readInstallationConnection(target));
          if(source==='alaska'||source==='delta'||source==='united')preflightFlightInstallation(target,directory,source,profile);
          if(JSON.stringify(readInstallationConnection(target))!==connection)throw Error();
        }catch(error){bound=false;throw error;}
      };
      await recoverPrepared({directory,source,profile,signal:controller.signal,connect:net.connect,
        identity:dispatch=>{if(dispatch.route!=='password')admitBrowserRoute();return net.identity(dispatch);},
        readSecret:async()=>{const read=await readCredential();if(!read)throw Error();credential=read;return read;},
        onStep:step=>emit(`prepared-${step}`),
        onCause:cause=>emit('refusal' in cause?`prepared-refused-${cause.refusal}`:`prepared-failed-${cause.step}`)});
      return result;
    }
    const input=await readCredential();
    if(!input)return result;
    credential=input;
    if(target.kind==='joint'&&JSON.stringify(readInstallationConnection(target))!==initialConnection)return result;
    if(!ownedProfile())return result;
    bound=true;
    if(source==='hilton'||source==='ihg'||source==='marriott'){
      result=await recoverSealedHotel(directory,source,profile,credential,controller.signal,step=>emit(`hotel-sealed-${step}`),target);
    } else {
      const flightSource=source,flightCredential=credential;
      const recoverFlight=async()=>{
        if(flightAdmission&&JSON.stringify(preflightFlightInstallation(flightAdmission.target,directory,flightSource,profile))!==JSON.stringify(flightAdmission))return result;
        // Alaska always has its implied route, so it is recovered in the everyday
        // Chrome like the others. This worker starts no browser of its own for it.
        if(route){
          // If the routed operation itself throws, no absent event can authorize
          // another password. Its returned receipt must establish safe evidence.
          routedEvidence={source:flightSource,route,passwordSubmission:'unknown',cleanup:'unknown',human:'none',disposition:'unknown-error'};
          const recovered=await recoverRoutedExtensionAccount(directory,flightSource,profile,flightCredential,controller.signal,route,emit,()=>process.stdout.write('verification-ready\n'),{},target);
          result=recovered.result;routedEvidence=recovered.evidence;
        }else if(flightSource==='alaska')result='failed';
        else result=await recoverExtensionAccount(directory,flightSource,profile,flightCredential,controller.signal,emit,()=>process.stdout.write('verification-ready\n'),target);
      };
      if(flightAdmission)await withFlightInstallation(flightAdmission.target,recoverFlight,flightAdmission.connection,flightAdmission.binding,
        flightAdmissionGuard(flightAdmission,directory,flightSource,profile));
      else await recoverFlight();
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
if (process.argv[2] === '--hotel-pairing') {
  try {
    const parsed=parseRecoveryInstallation('ihg',process.argv.slice(3));
    if(parsed.args.length)throw Error();
    await runHotelPairingMode(parsed.target);
  } catch { process.stdout.write('failed\n'); process.exitCode=1; }
} else if (process.argv[2] === '--password-pairing') {
  try {
    if(process.argv.length!==3)throw Error();
    await runPasswordPairingMode();
  } catch { process.stdout.write('failed\n'); process.exitCode=1; }
} else {
  const result=await run();
  process.stdout.write(result+'\n');
  process.exitCode=result==='authenticated'?0:1;
}
