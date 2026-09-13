import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromeExecutable } from './config.js';
import { profiles, type ProfileStore } from './profile.js';
import { diagnosticStep } from './diagnostics.js';
import { FlightError } from './errors.js';
import type { SourceName } from './sources.js';

type Ready = (signal?:AbortSignal)=>Promise<void>;
type Launch = (directory:string,url:string)=>ChildProcess;
const launchChrome:Launch=(directory,url)=>spawn(chromeExecutable,[
  '--user-data-dir='+directory,'--no-first-run','--no-default-browser-check','--new-window',url,
],{stdio:'ignore'});

// Manual login has no debugger, automation controller, credential reads, or injection.
// Chrome keeps its native storage protection. Only the dedicated child is closed.
export async function manualChrome(
  source:SourceName, profile:string, url:string, ready:Ready,
  store:ProfileStore=profiles, launch:Launch=launchChrome,
):Promise<void> {
  const target=new URL(url);
  if(target.origin!=='https://www.united.com'||source!=='united')throw new FlightError('INVALID_INPUT');
  diagnosticStep('profile-lock');
  await store.withLock(source,profile,async directory=>{
    if(fs.lstatSync(path.join(directory,'SingletonLock'),{throwIfNoEntry:false}))throw new FlightError('PROFILE_BUSY');
    diagnosticStep('manual-browser-launch');
    const child=launch(directory,url);
    const controller=new AbortController();
    let exited=false;
    const stopped=new Promise<void>(resolve=>{
      const done=()=>{exited=true;controller.abort();resolve();};
      child.once('exit',done);
      child.once('error',done);
    });
    await new Promise<void>((resolve,reject)=>{
      child.once('spawn',resolve);
      child.once('error',()=>reject(new FlightError('UNEXPECTED_RESPONSE')));
    });
    try {
      if(exited)throw new FlightError('BROWSER_CLOSED');
      try {await ready(controller.signal);}
      catch(error) {
        if(exited)throw new FlightError('BROWSER_CLOSED');
        if(error instanceof FlightError)throw error;
        throw new FlightError('UNEXPECTED_RESPONSE');
      }
      if(exited)throw new FlightError('BROWSER_CLOSED');
    } finally {
      if(!exited) {
        diagnosticStep('manual-browser-close');
        child.kill('SIGTERM');
        const reminder=setTimeout(()=>{
          console.log('The dedicated Chrome window is still closing. Close that window if prompted; its profile is preserved.');
        },15000);
        try {await stopped;} finally {clearTimeout(reminder);}
      }
    }
  });
}
