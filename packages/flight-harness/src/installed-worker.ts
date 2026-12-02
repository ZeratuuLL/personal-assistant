// Readiness of the installed signed worker for an Alaska recovery. A worker that
// predates the move to the everyday Chrome would open its own managed browser
// and submit the credential before any result could be refused, so it is never
// asked: the marker is read from the worker's signed resources first. This reads
// one public file; it starts nothing and needs neither the accessor nor Keychain.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const alaskaRecoveryField='flightAlaskaRecovery';
export const alaskaRecoveryMarker='extension-v1';
export const installedWorkerManifest=()=>path.join(os.homedir(),'Library','Application Support','Personal Assistant','PersonalAssistantWorker.app','Contents','Resources','worker','manifest.json');
// True only for a readable regular file of the caller, within the accessor's own
// size limit for it, whose field has exactly the marker value. The `sources`
// list, which has always named alaska, says nothing about this.
export function workerRecoversAlaskaInChrome(file=installedWorkerManifest()):boolean {
 let fd:number|undefined;
 try{
  fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  const stat=fs.fstatSync(fd);
  if(!stat.isFile()||stat.uid!==process.getuid?.()||stat.size===0||stat.size>4096)return false;
  const value:unknown=JSON.parse(fs.readFileSync(fd,'utf8'));
  return !!value&&typeof value==='object'&&!Array.isArray(value)&&(value as Record<string,unknown>)[alaskaRecoveryField]===alaskaRecoveryMarker;
 }catch{return false;}
 finally{if(fd!==undefined)fs.closeSync(fd);}
}
