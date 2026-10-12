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
 * absent; malformed or partial state is never absence. Every call in this JS
 * context is serialized on ONE module-level chain (not per storage wrapper), so
 * distinct wrappers over the same store cannot both observe absence. chrome.storage
 * has no compare-and-set: after writing, the stored value is re-read and returned
 * only if it is exactly the value this call generated; otherwise the call fails
 * closed and returns nothing. Every failure is `code: 'invalid-input'` with a fixed
 * message, never the stored value. */
export type InstallationMode='ordinary'|'upgrade'|'first-install';
let installationQueue:Promise<unknown>=Promise.resolve();
const refuse=(reason:string):Error=>Object.assign(new Error(reason),{code:'invalid-input' as const});
export function readInstallationId(storage:Pick<InstallationStorage,'get'>,mode:'ordinary'|'upgrade'):Promise<string>;
export function readInstallationId(storage:InstallationStorage,mode:InstallationMode,random?:Pick<Crypto,'getRandomValues'>):Promise<string>;
export function readInstallationId(storage:Pick<InstallationStorage,'get'>&Partial<Pick<InstallationStorage,'set'>>,mode:InstallationMode,random:Pick<Crypto,'getRandomValues'>=crypto):Promise<string> {
 const run=async():Promise<string>=>{
  if(!['ordinary','upgrade','first-install'].includes(mode))throw refuse('invalid-installation-mode');
  let saved:unknown;
  try{saved=await storage.get(installationStorageKey);}catch{throw refuse('installation-unreadable');}
  if(!saved||typeof saved!=='object')throw refuse('installation-unreadable');
  if(Object.hasOwn(saved,installationStorageKey)){
   const id=(saved as Record<string,unknown>)[installationStorageKey];
   if(!validInstallationId(id))throw refuse('invalid-installation');
   return id;
  }
  if(mode!=='first-install'||typeof storage.set!=='function')throw refuse('installation-missing');
  const id=Array.from(random.getRandomValues(new Uint8Array(32)),byte=>byte.toString(16).padStart(2,'0')).join('');
  if(!validInstallationId(id))throw refuse('invalid-installation');
  try{await storage.set({[installationStorageKey]:id});}catch{throw refuse('installation-unwritable');}
  let committed:unknown;
  try{committed=await storage.get(installationStorageKey);}catch{throw refuse('installation-unreadable');}
  const stored=committed&&typeof committed==='object'&&Object.hasOwn(committed,installationStorageKey)?(committed as Record<string,unknown>)[installationStorageKey]:undefined;
  // Return only the value actually stored, and only if it is the one generated here.
  if(stored!==id||!validInstallationId(stored))throw refuse('installation-changed');
  return stored;
 };
 const task=installationQueue.then(run,run);
 installationQueue=task.catch(()=>undefined);
 return task;
}
