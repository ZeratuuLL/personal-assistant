import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FlightError, renderError } from './errors.js';
export type DiagnosticStep = 'operation-started' | 'profile-lock' | 'browser-launch' | 'navigation' | 'session-check' | 'session-authenticated' | 'session-signed-out' | 'session-challenge' | 'session-unknown' | 'http-forbidden' | 'search-submit' | 'return-search' | 'return-continue-saver' | 'return-continue-flights' | 'response-parse' | 'response-html' | 'response-access-challenge' | 'response-invalid-json' | 'cache-hit' | 'cache-miss' | 'forced-refresh';
type Event = { at: string; step: DiagnosticStep };
const traces=new AsyncLocalStorage<Event[]>();
export function withDiagnostics<T>(work:()=>Promise<T>):Promise<T>{return traces.run([],work);}
export function diagnosticStep(step:DiagnosticStep):void {
  const events=traces.getStore();if(events&&events.length<100)events.push({at:new Date().toISOString(),step});
}
export interface FailureContext { operation?: string; source?: string; profile?: string }
const label=(value:string|undefined)=>value&&/^[a-z0-9_-]{1,32}$/.test(value)?value:undefined;
// Allowlisted diagnostics only: no raw exceptions/stacks, argv, URLs, account data,
// HTML, request headers, response bodies, or browser storage enter this writer.
export function reportFailure(error:unknown,context:FailureContext={},tmpRoot=os.tmpdir()):{text:string;exitCode:number;logPath?:string}{
  const safe=renderError(error);
  const source=label(context.source),profile=label(context.profile),operation=label(context.operation);
  const code=error instanceof FlightError?error.code:'UNEXPECTED_RESPONSE';
  const diagnostic={version:1,at:new Date().toISOString(),operation,source,profile,code,
    explanation:renderError(new FlightError(code)).text,
    events:traces.getStore()??[],
    note:'Safe operation diagnostics only. Unknown exception details are intentionally omitted.'};
  const summary=source&&profile?`Profile '${profile}' could not complete ${operation??'this operation'} with source '${source}'.`:
    source?`Source '${source}' could not complete ${operation??'this operation'}.`:safe.text;
  try{
    const directory=fs.mkdtempSync(path.join(tmpRoot,'flight-harness-error-'));
    fs.chmodSync(directory,0o700);
    const logPath=path.join(directory,'diagnostic.json');
    fs.writeFileSync(logPath,JSON.stringify(diagnostic,null,2)+'\n',{mode:0o600,flag:'wx'});
    return {text:`${summary} Logs saved at ${logPath}`,exitCode:safe.exitCode,logPath};
  }catch{
    return {text:`${summary} Diagnostic log could not be saved. Error code: ${code}.`,exitCode:safe.exitCode};
  }
}
