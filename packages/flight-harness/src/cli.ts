import { enrollCredentials, migrateCredentials } from './credential-accessor.js';
import { withDiagnostics, diagnosticStep, reportFailure, startDiagnosticLog, completeDiagnosticLog, type FailureContext } from "./diagnostics.js";
import { FlightError, SignedOutError, type ErrorCode } from "./errors.js";
import { RouteSearchError, mapExtensionTransport } from "./route-errors.js";
import { withFlightTrace, describeFlightTrace, flightTrace, traceSlug, traceAccountEvent, traceResults } from "./flight-trace.js";
import { recordAuthObservation } from "./auth-observations.js";
import type { SourceName } from "./sources.js";
import type { AccountSource } from "./provider-routes.js";
import { readInstallationConnection, resolveInstallationTarget, type InstallationTarget } from "../../browser-extension/src/installation-target.js";
import { pathToFileURL } from "node:url";
import { parseArgs, usage } from "./args.js";
import * as core from "./core.js";
import { renderResults } from "./render.js";
import {flightInstallationArgs,withFlightInstallation} from './installation.js';
import {preflightFlightInstallation,preflightFlightTransport,flightAdmissionGuard,flightTransportGuard} from './installation-preflight.js';
import {failedSignInNote,type SignInCause} from './pricing.js';
import {profiles} from './profile.js';
import {defaultProfile} from './default-profile.js';
import {associateJointAccount,mapJointAssociationError,admitSearchWithAssociation,jointAssociationEligible} from './joint-association.js';
import {withAccountObservation} from '../../credential-worker/src/extension-host.js';
import {withSignInNotice} from './extension-runtime/sign-in-notice.js';
export function main(argv = process.argv.slice(2), searchFlights = core.searchFlights): Promise<number> {
  // One sign-in notice deadline for the whole call (r35: the person hears within about 30 s).
  return withSignInNotice(() => withFlightTrace(() => withDiagnostics(() => execute(argv, searchFlights))));
}
// The request trace's operation name for each command.
const traceOperations: Partial<Record<string, string>> = {search: 'flights', 'auth-check': 'account', 'auth-associate': 'associate'};
// The terminal record: the error code, and the finite reason it was reached when one is known.
// A failure first ends the request or search step it interrupted, with the same code.
function traceResult(error?: unknown, open?: 'request' | 'search'): void {
  if (error === undefined) { flightTrace('result', 'operation', 'end', {outcome: 'completed'}); return; }
  const code = error instanceof FlightError ? error.code : 'UNEXPECTED_RESPONSE';
  const outcome = code === 'LOGIN_CANCELLED' ? 'cancelled' : code === 'LOGIN_TIMEOUT' || code === 'SEARCH_TIMEOUT' ? 'timeout' : 'failed';
  let cause = 'unclassified';
  try {
    if (error instanceof RouteSearchError) cause = error.failure.reason;
    else if (error instanceof SignedOutError) cause = error.confirmed ? 'signed-out-confirmed' : 'signed-out';
    else if (error instanceof FlightError) cause = 'flight-error';
  } catch { /* The code alone still stands. */ }
  if (open) flightTrace(open === 'request' ? 'admission' : 'search', open, 'end', {outcome: open === 'request' && outcome === 'failed' ? 'refused' : outcome, error: traceSlug(code)});
  flightTrace('result', 'operation', 'end', {outcome, error: traceSlug(code), cause});
}
// The airline commands that run on this Mac's joint browser installation; no other command needs Chrome.
const installationCommands: readonly string[] = ['auth-associate', 'search', 'auth-check'];
// The installation such a command uses: the recorded one, which an explicit pin must match.
function commandInstallation(pin?: InstallationTarget): InstallationTarget {
  try {
    if (!pin) return resolveInstallationTarget('joint');
    readInstallationConnection(pin);
    return pin;
  } catch (error) { mapExtensionTransport(error); }
}
// A joint search's one association: the ordinary sign-in notice, cancellable by signal.
async function searchAssociation(source: AccountSource, profile: string, target: InstallationTarget): Promise<void> {
  const abort = new AbortController(), cancel = () => abort.abort();
  process.once('SIGINT', cancel); process.once('SIGTERM', cancel);
  try {
    await associateJointAccount(source, profile, target, abort.signal, true,
      () => console.log(`Complete login or verification for profile '${profile}' with ${source} in the browser page. This request will resume automatically; close the tab to cancel.`));
  } finally { process.off('SIGINT', cancel); process.off('SIGTERM', cancel); }
}
async function execute(argv: string[], searchFlights:typeof core.searchFlights): Promise<number> {
  let context: FailureContext = {};
  let observation: {source: SourceName; profile: string; operation: 'auth-check'} | undefined;
  let result: 'authenticated' | ErrorCode = 'authenticated';
  let open: 'request' | 'search' | undefined;
  try {
    const selected=flightInstallationArgs(argv),command=parseArgs(selected.args);
    const source=command.kind==='search'?command.query.provider:'source' in command?command.source:undefined;
    let profile=command.kind==='search'?command.query.profile:'profile' in command?command.profile:undefined;
    const airline=source==='alaska'||source==='delta'||source==='united';
    context = command.kind === 'search' ? {operation:'search',source,profile} : {operation:command.kind,source,profile};
    describeFlightTrace(source,traceOperations[command.kind]??command.kind);
    flightTrace('admission','request','start');open='request';
    // The extension host's lifecycle events reach the trace.
    return await withAccountObservation(traceAccountEvent,async()=>{
    const usesInstallation=airline&&installationCommands.includes(command.kind);
    if(selected.target&&(!usesInstallation||!profile&&command.kind!=='search'))throw new FlightError('INVALID_INPUT');
    // An unsupported mode reports its own reason before any account admission.
    if(command.kind==='search')try{
      core.validateSearchRequest(command.query,command.options);
      // Expedia is read only with its saved access, and its prices are never member prices.
      if(command.visitor&&!airline)throw new FlightError('EXPEDIA_UNSUPPORTED');
    }
    catch(error){flightTrace('admission','request','end',{outcome:'refused',cause:'request-validation'});open=undefined;throw error;}
    // No profile named: the airline's one saved profile, decided here so that no caller has to look it up.
    const visitorRequested=command.kind==='search'&&command.visitor===true;
    if(command.kind==='search'&&airline&&!profile&&!visitorRequested){
      profile=command.query.profile=defaultProfile(profiles.list(source),()=>new FlightError('PROFILE_CHOICE_REQUIRED'))??'';
      if(profile){context={...context,profile};flightTrace('admission','default-profile','point');}
    }
    const target=usesInstallation?commandInstallation(selected.target):undefined;
    // Signed out (signed-out spec): no saved profile, a visitor search asked for, or a profile whose sign-in ends on the person's side.
    // The installation's connection is then transport only: no binding, credential or Keychain read.
    let signInFailure:SignInCause|undefined;
    const transport=(cause?:SignInCause)=>{const admitted=preflightFlightTransport(target!);signInFailure=cause;
      flightTrace('admission','signed-out','point',{cause:cause?cause.replace(/_/g,'-'):visitorRequested?'visitor-requested':'no-profile'});return admitted;};
    const directory=()=>profiles.require(source as AccountSource,profile!);
    const admit=()=>preflightFlightInstallation(target!,directory(),source as AccountSource,profile!);
    const searchAdmission=async(source:AccountSource,profile:string)=>{
      try{directory();}catch(error){if(error instanceof FlightError&&error.code==='PROFILE_NOT_FOUND')return transport('not_set_up');throw error;}
      return admitSearchWithAssociation(admit,()=>jointAssociationEligible(target!,directory(),source,profile),
        ()=>searchAssociation(source,profile,target!),source,transport);
    };
    const snapshot=command.kind!=='auth-associate'&&target&&(source==='alaska'||source==='delta'||source==='united')
      ?command.kind==='search'?profile?await searchAdmission(source,profile):transport():admit():undefined;
    const binding=snapshot&&'binding' in snapshot?(snapshot as ReturnType<typeof preflightFlightInstallation>).binding:undefined;
    context = command.kind === "search" ? {operation:"search", source:command.query.provider, profile:command.query.profile} : {operation:command.kind, ...("source" in command ? {source:command.source} : {}), ...("profile" in command ? {profile:command.profile} : {})};
    if (command.kind === 'auth-check') observation = {source: command.source, profile: command.profile, operation: command.kind};
    diagnosticStep("operation-started");
    flightTrace('admission','request','end',{outcome:'completed',cause:snapshot?'installation-preflight':'no-installation-target'});open=undefined;
    await withFlightInstallation(snapshot?.target,async()=>{switch (command.kind) {
      case 'auth-associate':{
        const abort=new AbortController(),cancel=()=>abort.abort();process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
        try{await associateJointAccount(command.source,command.profile,target!,abort.signal,command.interactive,()=>console.log(`Complete verification for profile '${command.profile}' with ${command.source} in the browser page. This request will resume automatically; close the tab to cancel.`));console.log('Joint account association verified.');}
        catch(error){mapJointAssociationError(error);}
        finally{process.off('SIGINT',cancel);process.off('SIGTERM',cancel);}
        break;
      }
      case "help": console.log(usage); break;
      case "sources": console.log(core.listSources().join("\n")); break;
      case "profiles": {
        const names = core.listProfiles(command.source).map(p => `${p.profile} · ${p.source}`);
        console.log(names.length ? names.join("\n") : `No profiles configured for ${command.source}. Use profile add --source ${command.source} --profile NAME.`);
        break;
      }
      case "profile-add": core.createProfile(command.source, command.profile); console.log(`Created ${command.source} profile '${command.profile}'.`); break;
      case "profile-delete": await core.deleteProfile(command.source, command.profile, command.confirmed); console.log(command.source === "expedia" ? "Local Expedia profile alias deleted. Its Keychain record was not changed." : "Local browser profile deleted."); break;
      case "auth-enroll": {
        if (command.source === "expedia") {
          // Device-owner setup: the alias must already exist, and Expedia is not contacted.
          console.log(`Enter the contact email for Expedia profile '${command.profile}' in the dialog on this Mac.`);
          await core.enrollExpediaContact(command.profile);
          console.log("Expedia contact saved in macOS Keychain. Expedia was not contacted; access has not been verified.");
          break;
        }
        const logPath = startDiagnosticLog(context);
        if (logPath) console.log("Enrollment diagnostics: " + logPath);
        console.log("Starting native Keychain credential enrollment.");
        await enrollCredentials(command.source, command.profile);
        console.log("Credentials enrolled in macOS Keychain. Provider login has not yet been verified.");
        break;
      }
      case "auth-migrate": {
        const logPath = startDiagnosticLog(context);
        if (logPath) console.log("Credential migration diagnostics: " + logPath);
        console.log("Migrating this credential to the shared Personal Assistant Keychain Accessor. If macOS asks, choose Always Allow for future background access.");
        await migrateCredentials(command.source, command.profile);
        console.log("The shared Keychain credential is migrated and fresh-process access is verified. Provider login has not been checked.");
        break;
      }
      case "auth-check": await core.checkAuthentication(command.source, command.profile); console.log(`${command.source} profile '${command.profile}' is authenticated.`); break;
      case "search": {
        flightTrace('search','search','start');open='search';
        const found=await searchFlights(command.query,command.options,{signInFailure,visitorRequested});
        const rendered=renderResults(found);
        traceResults(found);
        flightTrace('search','search','end',{outcome:'completed'});open=undefined;
        console.log(rendered);break;
      }
    }},snapshot?.connection,binding,snapshot&&(source==='alaska'||source==='delta'||source==='united')
      ?binding&&profile?flightAdmissionGuard(snapshot as ReturnType<typeof preflightFlightInstallation>,profiles.require(source,profile),source,profile):flightTransportGuard(snapshot):undefined,
      !!snapshot&&!binding);
    if (!completeDiagnosticLog()) console.error('The final diagnostic checkpoint could not be saved.');
    traceResult();
    return 0;
    });
  } catch (error) {
    traceResult(error, open);
    result = error instanceof FlightError ? error.code : 'UNEXPECTED_RESPONSE';
    const rendered = reportFailure(error, context);
    // On standard output: what the call still has to say beside its error (the task tool's `partial`).
    const signIn = error instanceof FlightError ? failedSignInNote(error.pricingSession) : undefined;
    if (signIn) console.log(signIn);
    console.error(rendered.text);
    return rendered.exitCode;
  } finally {
    if (observation && !recordAuthObservation(observation.source, observation.profile, observation.operation, result))
      console.error('The historical authentication observation could not be saved.');
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main();
