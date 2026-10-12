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

/** Hotels 1.0 (Ruling 6) mode-aware access to the same authoritative value.
 * `ordinary` and `upgrade` are read-only: absent, malformed or unreadable state
 * is refused and nothing is generated (the read-only storage type enforces it).
 * Only explicit `first-install` may generate, and only when the key is genuinely
 * absent; malformed or partial state is never absence. Calls on one storage
 * object are serialized so concurrent first installs commit at most one value.
 * Errors carry fixed messages only, never the stored value. */
export type InstallationMode='ordinary'|'upgrade'|'first-install';
const installationQueues=new WeakMap<object,Promise<unknown>>();
export function readInstallationId(storage:Pick<InstallationStorage,'get'>,mode:'ordinary'|'upgrade'):Promise<string>;
export function readInstallationId(storage:InstallationStorage,mode:InstallationMode,random?:Pick<Crypto,'getRandomValues'>):Promise<string>;
export function readInstallationId(storage:Pick<InstallationStorage,'get'>&Partial<Pick<InstallationStorage,'set'>>,mode:InstallationMode,random:Pick<Crypto,'getRandomValues'>=crypto):Promise<string> {
 const run=async():Promise<string>=>{
  if(!['ordinary','upgrade','first-install'].includes(mode))throw new Error('invalid-installation-mode');
  const saved:unknown=await storage.get(installationStorageKey);
  if(!saved||typeof saved!=='object')throw new Error('installation-unreadable');
  if(Object.hasOwn(saved,installationStorageKey)){
   const id=(saved as Record<string,unknown>)[installationStorageKey];
   if(!validInstallationId(id))throw new Error('invalid-installation');
   return id;
  }
  if(mode!=='first-install'||typeof storage.set!=='function')throw new Error('installation-missing');
  const id=Array.from(random.getRandomValues(new Uint8Array(32)),byte=>byte.toString(16).padStart(2,'0')).join('');
  if(!validInstallationId(id))throw new Error('invalid-installation');
  await storage.set({[installationStorageKey]:id});
  const committed:unknown=await storage.get(installationStorageKey);
  if(!committed||typeof committed!=='object'||(committed as Record<string,unknown>)[installationStorageKey]!==id)throw new Error('installation-changed');
  return id;
 };
 const previous=installationQueues.get(storage)??Promise.resolve();
 const task=previous.then(run,run);
 installationQueues.set(storage,task.catch(()=>undefined));
 return task;
}
