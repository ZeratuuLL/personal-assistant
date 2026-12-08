import {setupAuthentication} from './auth-setup.js';
import { enrollCredentials, migrateCredentials } from './credential-accessor.js';
import { withDiagnostics, diagnosticStep, reportFailure, startDiagnosticLog, completeDiagnosticLog, type FailureContext } from "./diagnostics.js";
import { serveBridge, bridgeRequest } from "./bridge/runtime.js";
import { migrateProfile } from "./profile-migration.js";
import { FlightError, type ErrorCode } from "./errors.js";
import { recordAuthObservation } from "./auth-observations.js";
import type { SourceName } from "./sources.js";
import { pathToFileURL } from "node:url";
import { parseArgs, usage } from "./args.js";
import * as core from "./core.js";
import { renderResults } from "./render.js";
export function main(argv = process.argv.slice(2), searchFlights = core.searchFlights, setup = setupAuthentication): Promise<number> {
  return withDiagnostics(() => execute(argv, searchFlights, setup));
}
async function execute(argv: string[], searchFlights:typeof core.searchFlights, setupAuthentication:typeof import('./auth-setup.js').setupAuthentication): Promise<number> {
  let context: FailureContext = {};
  let observation: {source: SourceName; profile: string; operation: 'auth-check' | 'auth-login'} | undefined;
  let result: 'authenticated' | ErrorCode = 'authenticated';
  try {
    const command = parseArgs(argv);
    context = command.kind === "search" ? {operation:"search", source:command.query.provider, profile:command.query.profile} : {operation:command.kind, ...("source" in command ? {source:command.source} : {}), ...("profile" in command ? {profile:command.profile} : {})};
    if (command.kind === 'auth-check' || command.kind === 'auth-login') observation = {source: command.source, profile: command.profile, operation: command.kind};
    diagnosticStep("operation-started");
    switch (command.kind) {
      case "help": console.log(usage); break;
      case "browser-start": await serveBridge(command.profile); break;
      case "browser-status": {
        const state=await bridgeRequest(command.profile);
        console.log("connected" in state && state.connected ? "United tab connected." : "United tab not connected. Click the extension on the United tab you want to use.");
        break;
      }
      case "browser-inspect": case "browser-login": case "browser-open": {
        const state=await bridgeRequest(command.profile,command.kind==="browser-login"?"open-login":command.kind==="browser-open"?"open-search":"inspect");
        if (!("page" in state)) throw new FlightError("UNEXPECTED_RESPONSE");
        console.log(`United page: ${state.page}. Session evidence: ${state.session}. Login form: ${state.loginForm?"shown":"not shown"}. Search form: ${state.searchForm?"shown":"not shown"}. Site error: ${state.errorShown?"shown":"not shown"}.`);
        break;
      }
      case "sources": console.log(core.listSources().join("\n")); break;
      case "profiles": {
        const names = core.listProfiles(command.source).map(p => `${p.profile} · ${p.source}`);
        console.log(names.length ? names.join("\n") : `No profiles configured for ${command.source}. Use profile add --source ${command.source} --profile NAME.`);
        break;
      }
      case "profile-migrate": await migrateProfile(command.source, command.profile, command.from); console.log("Profile copied to device-local storage. Original preserved; verify with auth check before retiring it."); break;
      case "profile-add": core.createProfile(command.source, command.profile); console.log(`Created ${command.source} profile '${command.profile}'.`); break;
      case "profile-delete": await core.deleteProfile(command.source, command.profile, command.confirmed); console.log(command.source === "expedia" ? "Local Expedia profile alias deleted. Its Keychain record was not changed." : "Local browser profile deleted."); break;
      case "auth-setup": {
        const logPath=startDiagnosticLog(context);
        if(logPath)console.log('Setup diagnostics: '+logPath);
        const setup=await setupAuthentication(command.source,command.profile,()=>console.log('Starting secure macOS credential enrollment.'),
          ()=>console.log(`Complete login or verification for profile '${command.profile}' with ${command.source} in the browser page. This request will resume automatically; close the tab to cancel.`));
        console.log(command.source+" profile '"+command.profile+"': credentials stored in Keychain; session authenticated; account verified.");
        const methods:Record<typeof setup.method,string>={
          'password-login':'Stored credentials were submitted; the account was verified after reopening.',
          'credential-recovery':'Stored-credential recovery was attempted; the account was verified after reopening.',
          'manual-login':'The session was verified after browser login or verification.',
          'session-reused':'The verified session was reused; no credential recovery was needed during this run.',
        };
        console.log(methods[setup.method]);
        break;
      }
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
      case "auth-login": {
        const logPath = startDiagnosticLog(context);
        console.log(logPath ? 'Login diagnostics: ' + logPath : 'Live login diagnostics could not be saved.');
        console.log("Checking the saved session.");
        let passwordSubmitted = false, passwordAttempted = false;
        try {await core.login(command.source, command.profile, {
          interactive:command.interactive,
          onRecoveryEvidence:events=>{passwordSubmitted=events.includes("password-submitted");passwordAttempted=events.includes("password-form-action");},
          onVerificationReady: () => console.log(`Complete login or verification for profile '${command.profile}' with ${command.source} in the browser page. This request will resume automatically; close the tab to cancel.`),
          onCredentialEnrollmentReady: () => console.log("Credentials are not enrolled. Starting native Keychain setup."),
          onManualLoginReady: () => console.log("Sign in in the dedicated browser. Completion is detected automatically; close the login tab to cancel."),
        });}catch(error){
          if(passwordAttempted)console.log("The saved password form action was attempted; authentication was not confirmed.");
          if(passwordSubmitted && error instanceof FlightError && error.code==='VERIFICATION_REQUIRED')
            console.log("Credentials were submitted from Keychain; provider verification is pending. No visible browser was opened.");
          throw error;
        }
        console.log(`${command.source} profile '${command.profile}' is authenticated.`);
        if(passwordAttempted)console.log("The saved password form action completed and the account was verified on a separate check.");
        if(passwordSubmitted) console.log("Credentials were submitted from Keychain; authentication was confirmed after reopening the browser.");
        break;
      }
      case "search": console.log(renderResults(await searchFlights(command.query, command.options))); break;
    }
    if (!completeDiagnosticLog()) console.error('The final diagnostic checkpoint could not be saved.');
    return 0;
  } catch (error) {
    result = error instanceof FlightError ? error.code : 'UNEXPECTED_RESPONSE';
    const rendered = reportFailure(error, context);
    console.error(rendered.text);
    return rendered.exitCode;
  } finally {
    if (observation && !recordAuthObservation(observation.source, observation.profile, observation.operation, result))
      console.error('The historical authentication observation could not be saved.');
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main();
