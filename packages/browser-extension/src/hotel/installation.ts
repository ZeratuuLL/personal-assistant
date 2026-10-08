import {validInstallationId} from './installation-protocol.js';

export const installationStorageKey='hotelInstallationIdV1';
export interface InstallationStorage {
 get(key:string):Promise<Record<string,unknown>>;
 set(items:Record<string,unknown>):Promise<void>;
}
// Only the service worker owns this identifier. Read on each explicit probe so
// reset/replacement is observable; malformed stored state never silently rotates.
export function createInstallationReader(storage:InstallationStorage,random:Pick<Crypto,'getRandomValues'>=crypto):()=>Promise<string> {
 let pending:Promise<string>|undefined;
 const read=async()=>{
  const saved=await storage.get(installationStorageKey);
  if(Object.hasOwn(saved,installationStorageKey)){
   const id=saved[installationStorageKey];
   if(!validInstallationId(id))throw new Error('invalid-installation');
   return id;
  }
  const bytes=random.getRandomValues(new Uint8Array(32));
  const id=Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
  await storage.set({[installationStorageKey]:id});
  const committed=await storage.get(installationStorageKey);
  if(committed[installationStorageKey]!==id)throw new Error('installation-changed');
  return id;
 };
 return ()=>{
  if(!pending)pending=read().finally(()=>{pending=undefined;});
  return pending;
 };
}
