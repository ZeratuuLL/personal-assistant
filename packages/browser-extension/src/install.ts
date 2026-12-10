import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {createHash, createPublicKey, generateKeyPairSync, randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {BridgeError} from './errors.js';
import {requestContext, exactKeys, validProfile} from './protocol.js';
export interface LegacyConnection {
  version: 1; source: string; profile: string; token: string; port: number; publicKey: string; extensionId: string;
}
export interface Connection {
  version: 2; token: string; port: number; publicKey: string; extensionId: string; extensionDirectory: string;
}
export function repositoryRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  while (true) {
    const file = path.join(dir, 'package.json');
    if (fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8')).name === 'personal-assistant') return dir;
    const parent = path.dirname(dir); if (parent === dir) throw new BridgeError('BRIDGE_BUILD_REQUIRED'); dir = parent;
  }
}
export function defaultStateRoot(): string {
  const home = os.homedir();
  const base = process.platform === 'darwin' ? path.join(home,'Library','Application Support') :
    process.platform === 'win32' ? process.env.LOCALAPPDATA || path.join(home,'AppData','Local') :
    process.env.XDG_DATA_HOME || path.join(home,'.local','share');
  return path.join(base, 'Personal Assistant', 'browser-bridge');
}
export function outsideCheckout(root: string): void {
  if (!path.isAbsolute(root)) throw new BridgeError('INVALID_INPUT');
  let current = root;
  while (!fs.existsSync(current)) current = path.dirname(current);
  current = fs.realpathSync(current);
  while (true) {
    if (fs.existsSync(path.join(current, '.git'))) throw new BridgeError('BRIDGE_STATE_IN_REPOSITORY');
    const parent = path.dirname(current); if (parent === current) break; current = parent;
  }
}
function directory(file: string, create = false, modes: readonly number[] = [0o700]): void {
  if (create) fs.mkdirSync(file, {recursive:true, mode:0o700});
  const stat = fs.lstatSync(file, {throwIfNoEntry:false});
  if (!stat) throw new BridgeError('BRIDGE_SETUP_REQUIRED');
  if (!stat.isDirectory() || stat.isSymbolicLink() || (process.getuid && stat.uid !== process.getuid()) ||
      (process.platform !== 'win32' && !modes.includes(stat.mode & 0o777))) throw new BridgeError('BRIDGE_STATE_INVALID');
}
/** Read-only readers accept an installed extension directory at exactly 0700 or
 * exactly 0500 (clause 16 protection, Ruling 5 Q7). Every create, pre-write and
 * write path keeps exact 0700. */
export const installedExtensionDirectoryModes: readonly number[] = Object.freeze([0o700, 0o500]);
export function privateRead(file: string, limit = 32768): string {
  let fd: number | undefined;
  try {
    if (fs.lstatSync(file).isSymbolicLink()) throw new BridgeError('BRIDGE_STATE_INVALID');
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > limit || (process.getuid && stat.uid !== process.getuid()) ||
        (process.platform !== 'win32' && (stat.mode & 0o777) !== 0o600)) throw new BridgeError('BRIDGE_STATE_INVALID');
    return fs.readFileSync(fd, 'utf8');
  } catch (error) { if (error instanceof BridgeError) throw error; throw new BridgeError('BRIDGE_STATE_INVALID'); }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}
function atomicWrite(file: string, contents: string): void {
  if (fs.lstatSync(file, {throwIfNoEntry:false})?.isSymbolicLink()) throw new BridgeError('BRIDGE_STATE_INVALID');
  const temp = file + '.' + randomBytes(8).toString('hex');
  try { fs.writeFileSync(temp, contents, {mode:0o600, flag:'wx'}); fs.renameSync(temp, file); }
  finally { fs.rmSync(temp, {force:true}); }
}
export function atomicExtensionWrite(file:string,contents:string):void{
  if(fs.lstatSync(file,{throwIfNoEntry:false})?.isSymbolicLink())throw new BridgeError('BRIDGE_STATE_INVALID');
  const temp=path.join(path.dirname(file),'.'+path.basename(file)+'.install-'+randomBytes(8).toString('hex'));
  let fd:number|undefined;
  try{
    fd=fs.openSync(temp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL,0o600);
    fs.writeFileSync(fd,contents);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
    fs.renameSync(temp,file);
  }finally{if(fd!==undefined)fs.closeSync(fd);fs.rmSync(temp,{force:true});}
}
export function extensionId(key: string): string {
  try {
    const bytes = Buffer.from(key, 'base64');
    const parsed = createPublicKey({key:bytes, format:'der', type:'spki'});
    if (parsed.asymmetricKeyType !== 'rsa' || (parsed.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw Error();
    return [...createHash('sha256').update(bytes).digest('hex').slice(0,32)].map(c => String.fromCharCode(97 + parseInt(c,16))).join('');
  } catch { throw new BridgeError('BRIDGE_STATE_INVALID'); }
}
function validIdentity(value: Record<string, unknown>): boolean {
  return typeof value.token === 'string' && /^[a-f0-9]{64}$/.test(value.token) &&
    Number.isInteger(value.port) && Number(value.port) >= 1024 && Number(value.port) <= 65535 &&
    typeof value.publicKey === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(value.publicKey) &&
    value.extensionId === extensionId(value.publicKey);
}
function exists(file: string): boolean { return !!fs.lstatSync(file,{throwIfNoEntry:false}); }
// The extension directory is `extension`, or a migrated legacy `delta/PROFILE/extension`.
function validExtensionRelative(relative: string): boolean {
  const parts = relative.split('/');
  return relative === 'extension' || (parts.length === 3 && parts[0] === 'delta' && validProfile(parts[1]) && parts[2] === 'extension');
}
function extensionDirectory(root: string, relative: string, create = false, installed = false): string {
  if (!validExtensionRelative(relative)) throw new BridgeError('BRIDGE_STATE_INVALID');
  if (create && installed) throw new BridgeError('BRIDGE_STATE_INVALID');
  let current = root;
  const components = relative.split('/');
  components.forEach((component, index) => {
    current = path.join(current,component);
    directory(current,create,installed && index === components.length - 1 ? installedExtensionDirectoryModes : undefined);
  });
  return current;
}
function readLegacy(root: string, source: string, profile: string): LegacyConnection {
  requestContext(source,profile);
  for (const dir of [root,path.join(root,source),path.join(root,source,profile)]) directory(dir);
  const file=path.join(root,source,profile,'connection.json');
  if (!exists(file)) throw new BridgeError('BRIDGE_SETUP_REQUIRED');
  let value: unknown;
  try { value=JSON.parse(privateRead(file)); } catch { throw new BridgeError('BRIDGE_STATE_INVALID'); }
  if (!exactKeys(value,['version','source','profile','token','port','publicKey','extensionId']) ||
      value.version !== 1 || value.source !== source || value.profile !== profile || !validIdentity(value)) throw new BridgeError('BRIDGE_STATE_INVALID');
  extensionDirectory(root,source+'/'+profile+'/extension');
  return value as unknown as LegacyConnection;
}
export function readDeviceConnectionRecord(root:string):Connection {
  const file=path.join(root,'connection.json');
  if (!exists(file)) throw new BridgeError('BRIDGE_SETUP_REQUIRED');
  let value: unknown;
  try { value=JSON.parse(privateRead(file)); } catch { throw new BridgeError('BRIDGE_STATE_INVALID'); }
  if (!exactKeys(value,['version','token','port','publicKey','extensionId','extensionDirectory']) ||
      value.version !== 2 || !validIdentity(value) || typeof value.extensionDirectory !== 'string') throw new BridgeError('BRIDGE_STATE_INVALID');
  return value as unknown as Connection;
}
// N9a-3 fix 2 (narrow lease): a root whose 1.0 transition marker records an unfinished
// explicit first-install that has not yet reached `prepared` (`identity-pending`) is partial
// state, never a usable installation. Only a marker that parses and says exactly that is
// refused; every other reader rule is unchanged.
const transitionMarkerName='hotels-connector-transition.json';
function firstInstallIdentityPending(root:string):boolean{
  const file=path.join(root,transitionMarkerName);
  if(!exists(file))return false;
  let value:unknown;
  try{value=JSON.parse(privateRead(file,16384));}catch{return false;}
  return !!value&&typeof value==='object'&&!Array.isArray(value)&&(value as Record<string,unknown>).kind==='install'&&
    (value as Record<string,unknown>).mode==='first-install'&&(value as Record<string,unknown>).phase==='identity-pending';
}
export function readDeviceConnection(root: string): Connection {
  outsideCheckout(root); directory(root);
  if(firstInstallIdentityPending(root))throw new BridgeError('BRIDGE_STATE_INVALID');
  const value=readDeviceConnectionRecord(root);
  extensionDirectory(root,value.extensionDirectory,false,true);return value;
}
export function readConnection(root: string, source: string, profile: string): Connection | LegacyConnection {
  requestContext(source,profile); outsideCheckout(root); directory(root);
  // Transitional compatibility is selected from local state, never from a peer's hello.
  if (exists(path.join(root,'connection.json'))) return readDeviceConnection(root);
  return readLegacy(root,source,profile);
}
function legacyCandidates(root: string): LegacyConnection[] {
  const delta=path.join(root,'delta');
  if (!exists(delta)) return [];
  directory(delta);
  const values: LegacyConnection[]=[];
  for (const profile of fs.readdirSync(delta)) {
    if (!validProfile(profile)) continue;
    directory(path.join(delta,profile));
    if (exists(path.join(delta,profile,'connection.json'))) values.push(readLegacy(root,'delta',profile));
  }
  return values;
}
export async function unusedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve,reject) => { server.once('error',reject); server.listen(0,'127.0.0.1',resolve); });
  const port = (server.address() as net.AddressInfo).port;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}
function bundleFiles(bundleDir: string): {worker: string; manifest: Record<string,unknown>} {
  try {
    const worker=fs.readFileSync(path.join(bundleDir,'worker.js'),'utf8');
    const manifest=JSON.parse(fs.readFileSync(path.join(bundleDir,'manifest.json'),'utf8'));
    if (manifest.manifest_version !== 3 || typeof manifest.name !== 'string' || !manifest.name.trim() ||
        typeof manifest.version !== 'string' || !/^\d+(?:\.\d+){0,3}$/.test(manifest.version) ||
        !worker || worker.length > 2*1024*1024) throw Error();
    return {worker,manifest};
  } catch { throw new BridgeError('BRIDGE_BUILD_REQUIRED'); }
}
function recoverExtensionSwap(root:string,relative:string):void {
  if(!validExtensionRelative(relative))throw new BridgeError('BRIDGE_STATE_INVALID');
  const extension=path.join(root,relative),parent=path.dirname(extension);
  directory(parent);
  try{
    const names=fs.readdirSync(parent).filter(name=>/^\.extension-(?:staging|backup)-[a-f0-9]{16}$/.test(name));
    const backups=names.filter(name=>name.startsWith('.extension-backup-'));
    for(const name of names)directory(path.join(parent,name));
    if(!exists(extension)){
      if(backups.length>1)throw new BridgeError('BRIDGE_STATE_INVALID');
      if(backups.length===1)fs.renameSync(path.join(parent,backups[0]!),extension);
    }
    for(const name of names){const candidate=path.join(parent,name);if(exists(candidate))fs.rmSync(candidate,{recursive:true});}
  }catch(error){if(error instanceof BridgeError)throw error;throw new BridgeError('BRIDGE_STATE_INVALID');}
}
// Install lock (N9a-3 fixes 1-2, lease on acquisition/release only).
// New-style acquirers are serialized by an OS advisory lock (the existing flock helper,
// released by the kernel when its holder dies), held for the whole operation. Under it:
// - the canonical `.extension-install-lock` directory and its owner file appear together
//   (owner written in a private temp directory renamed onto the lock path);
// - a canonical lock whose owner is a numeric PID is reclaimed only when kill(pid, 0)
//   reports ESRCH; a live owner is busy;
// - ambiguous legacy state (an ownerless directory, an empty or corrupt owner file) is never
//   reclaimed by software and fails closed. An operator must confirm that no 0.3 command is
//   running and then remove the exact entry named by the error. No time grace or open-file
//   snapshot can make automatic removal safe against an old writer.
// Older 0.3 helpers do not take the OS lock; their own pre-existing reclaim race remains
// theirs, and participating-checkout guards (N9a-6) stop them before cutover.
const installLockName='.extension-install-lock';
const installLockPublicationTemp=/^\.extension-install-lock\.new-[a-f0-9]{16}$/;
const installLockMovedTemp=/^\.extension-install-lock\.moved-[a-f0-9]{16}$/;
// Compatibility with pre-release 1.0 builds that did not distinguish their temp roles.
const installLockUndifferentiatedTemp=/^\.extension-install-lock\.[a-f0-9]{16}$/;
export type InstallLockState={kind:'absent'}|{kind:'held';pid:string}|{kind:'dead';pid:string}|{kind:'ambiguous'};
function safePath(value:string):string{return JSON.stringify(value).replace(/[\p{Cc}\p{Cf}]/gu,character=>'\\u'+character.codePointAt(0)!.toString(16).padStart(4,'0'));}
class AmbiguousInstallLockError extends BridgeError{
  constructor(readonly entry:string){super('BRIDGE_STATE_INVALID');this.message='The install lock entry '+safePath(entry)+' has no trustworthy owner. An operator must confirm that no 0.3 command is running, then remove that exact entry manually.';}
}
/** Allows the deliberate installer to preserve the actionable stale-lock path. */
export function ambiguousInstallLockEntry(error:unknown):string|undefined{return error instanceof AmbiguousInstallLockError?error.entry:undefined;}
function readLockOwner(dir:string):{kind:'pid';value:string}|{kind:'ambiguous'}{
  directory(dir);
  const file=path.join(dir,'owner');
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  if(!stat)return {kind:'ambiguous'};
  let value:string;
  try{value=privateRead(file,32);}catch{return {kind:'ambiguous'};}
  return /^[1-9]\d{0,9}$/.test(value)?{kind:'pid',value}:{kind:'ambiguous'};
}
function ownerAlive(value:string):boolean{
  try{process.kill(Number(value),0);return true;}catch(error){return (error as NodeJS.ErrnoException).code!=='ESRCH';}
}
/** Read-only classification of the canonical install lock. */
export function inspectInstallLock(root:string):InstallLockState{
  const lock=path.join(root,installLockName);
  if(!fs.lstatSync(lock,{throwIfNoEntry:false}))return {kind:'absent'};
  const owner=readLockOwner(lock);
  if(owner.kind==='ambiguous')return owner;
  return ownerAlive(owner.value)?{kind:'held',pid:owner.value}:{kind:'dead',pid:owner.value};
}
// The OS lock is a non-blocking flock(2) on the connection root directory itself, held by a
// helper process for the whole operation and released by the kernel when that process (or
// this one, closing its pipe) exits, including SIGKILL. It adds no file to the root. The
// helper uses the repository's uv environment, like the existing profile-lock helper.
const directoryLockHelper=[
  'import fcntl, os, stat, sys',
  'try:',
  '    fd = os.open(sys.argv[1], os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)',
  '    info = os.fstat(fd)',
  '    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid():',
  '        raise ValueError("invalid")',
  '    try:',
  '        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)',
  '    except BlockingIOError:',
  '        print("BUSY", flush=True)',
  '        sys.exit(4)',
  '    print("LOCKED", flush=True)',
  '    sys.stdin.buffer.read()',
  'except Exception:',
  '    print("ERROR", flush=True)',
  '    sys.exit(12)',
].join('\n');
async function withOsInstallLock<T>(root:string,work:()=>Promise<T>):Promise<T>{
  const localUv=path.join(os.homedir(),'.local','bin','uv');
  const child=spawn(fs.existsSync(localUv)?localUv:'uv',['run','--no-sync','python','-c',directoryLockHelper,root],
    {cwd:repositoryRoot(),stdio:['pipe','pipe','ignore']});
  child.stdin.on('error',()=>{});
  let exited=false,lost=false;
  const finished=new Promise<void>(resolve=>{
    child.once('error',()=>{exited=true;resolve();});
    child.once('exit',()=>{exited=true;lost=true;resolve();});
  });
  try{
    await new Promise<void>((resolve,reject)=>{
      const timer=setTimeout(()=>done(new BridgeError('PROFILE_BUSY')),15000);
      let output='';
      function done(error?:BridgeError){clearTimeout(timer);child.stdout.off('data',read);error?reject(error):resolve();}
      function read(chunk:Buffer){
        output+=chunk.toString();
        if(output.includes('\n'))done(output.trim()==='LOCKED'?undefined:new BridgeError(output.trim()==='BUSY'?'PROFILE_BUSY':'BRIDGE_STATE_INVALID'));
        else if(output.length>64)done(new BridgeError('BRIDGE_STATE_INVALID'));
      }
      child.stdout.on('data',read);
      void finished.then(()=>done(new BridgeError('BRIDGE_STATE_INVALID')));
    });
    const value=await work();
    if(lost)throw new BridgeError('BRIDGE_STATE_INVALID');
    return value;
  }finally{
    if(!exited)child.stdin.end();
    const timer=setTimeout(()=>child.kill('SIGKILL'),5000);
    await finished;clearTimeout(timer);
  }
}
function removePublicationTemps(root:string):void{
  // Only 1.0 creates `.new-*`, and only while holding this OS lock. Any one found here is
  // our own crash leftover, including a crash before or during the owner write.
  for(const name of fs.readdirSync(root))if(installLockPublicationTemp.test(name))fs.rmSync(path.join(root,name),{recursive:true,force:true});
}
function inspectMovedLocks(root:string):Array<{dir:string;owner:string}>{
  // A moved entry can contain a canonical legacy lock displaced during a collision.
  // Classify every one before further cleanup so a live or ambiguous old writer refuses.
  const removable:Array<{dir:string;owner:string}>=[];
  for(const name of fs.readdirSync(root))if(installLockMovedTemp.test(name)||installLockUndifferentiatedTemp.test(name)){
    const dir=path.join(root,name);
    try{
      const stat=fs.lstatSync(dir),entries=fs.readdirSync(dir);
      if(!stat.isDirectory()||stat.isSymbolicLink()||entries.length!==1||entries[0]!=='owner')throw new AmbiguousInstallLockError(dir);
      const owner=readLockOwner(dir);
      if(owner.kind!=='pid'||ownerAlive(owner.value))throw new AmbiguousInstallLockError(dir);
      removable.push({dir,owner:owner.value});
    }catch(error){if(error instanceof AmbiguousInstallLockError)throw error;throw new AmbiguousInstallLockError(dir);}
  }
  return removable;
}
function removeMovedLocks(temps:ReadonlyArray<{dir:string;owner:string}>):void{
  for(const temp of temps)try{
    const entries=fs.readdirSync(temp.dir),confirmed=readLockOwner(temp.dir);
    if(entries.length!==1||entries[0]!=='owner'||confirmed.kind!=='pid'||confirmed.value!==temp.owner||ownerAlive(confirmed.value))throw new AmbiguousInstallLockError(temp.dir);
    fs.rmSync(temp.dir,{recursive:true});
  }catch(error){if(error instanceof AmbiguousInstallLockError)throw error;throw new AmbiguousInstallLockError(temp.dir);}
}
/** Move the canonical lock aside, delete it only if its owner is still `pid`, else restore it. */
function removeOwnedLock(root:string,pid:string):boolean{
  const lock=path.join(root,installLockName),tomb=path.join(root,installLockName+'.moved-'+randomBytes(8).toString('hex'));
  try{fs.renameSync(lock,tomb);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return false;throw error;}
  let owner:ReturnType<typeof readLockOwner>|undefined;
  try{owner=readLockOwner(tomb);}catch{owner=undefined;}
  if(owner?.kind==='pid'&&owner.value===pid){fs.rmSync(tomb,{recursive:true});return true;}
  try{fs.renameSync(tomb,lock);}catch{/* the path was taken again; leave the moved lock for inspection */}
  return false;
}
function publishLock(root:string):boolean{
  const lock=path.join(root,installLockName),temp=path.join(root,installLockName+'.new-'+randomBytes(8).toString('hex'));
  fs.mkdirSync(temp,{mode:0o700});
  try{
    fs.chmodSync(temp,0o700);
    fs.writeFileSync(path.join(temp,'owner'),String(process.pid),{mode:0o600,flag:'wx'});
    // Never replace existing state: the path must still be absent under the OS lock.
    if(fs.lstatSync(lock,{throwIfNoEntry:false}))return false;
    try{fs.renameSync(temp,lock);return true;}
    catch(error){const code=(error as NodeJS.ErrnoException).code;if(code==='EEXIST'||code==='ENOTEMPTY'||code==='ENOTDIR'||code==='EISDIR')return false;throw error;}
  }finally{fs.rmSync(temp,{recursive:true,force:true});}
}
// In-process callers queue per root (the former synchronous lock never overlapped within a
// process); other processes are refused by the non-blocking OS lock as before.
const installLockQueues=new Map<string,Promise<unknown>>();
export async function withInstallLock<T>(root:string,operation:()=>T,preflight?:()=>void|(()=>void)):Promise<T>{
  return queueInstallLock(root,operation,preflight);
}
async function queueInstallLock<T>(root:string,operation:()=>T,preflight?:()=>void|(()=>void)):Promise<T>{
  const key=path.resolve(root),previous=installLockQueues.get(key)??Promise.resolve();
  const current=previous.catch(()=>{}).then(()=>lockedOperation(root,operation,preflight));
  const settled=current.catch(()=>{});
  installLockQueues.set(key,settled);
  void settled.then(()=>{if(installLockQueues.get(key)===settled)installLockQueues.delete(key);});
  return current;
}
async function lockedOperation<T>(root:string,operation:()=>T,preflight?:()=>void|(()=>void)):Promise<T>{
  return withOsInstallLock(root,async()=>{
    const mine=String(process.pid);
    // Each caller translates its preflight filesystem failures into its own fixed error
    // set; deliberate validation refusals therefore pass through unchanged.
    const prepare=preflight?.();
    let initial:InstallLockState;
    let movedLocks:ReturnType<typeof inspectMovedLocks>;
    try{
      removePublicationTemps(root);
      initial=inspectInstallLock(root);
      if(initial.kind==='held')throw new BridgeError('PROFILE_BUSY');
      if(initial.kind==='ambiguous')throw new AmbiguousInstallLockError(path.join(root,installLockName));
      movedLocks=inspectMovedLocks(root);
    }catch(error){if(error instanceof BridgeError)throw error;throw new BridgeError('BRIDGE_STATE_INVALID');}
    prepare?.();
    try{
      removeMovedLocks(movedLocks);
      if(initial.kind==='dead'&&!removeOwnedLock(root,initial.pid)){
        const changed=inspectInstallLock(root);
        if(changed.kind==='ambiguous')throw new AmbiguousInstallLockError(path.join(root,installLockName));
        throw new BridgeError('PROFILE_BUSY');
      }
      if(!publishLock(root)){
        const changed=inspectInstallLock(root);
        if(changed.kind==='ambiguous')throw new AmbiguousInstallLockError(path.join(root,installLockName));
        throw new BridgeError(changed.kind==='held'?'PROFILE_BUSY':'BRIDGE_STATE_INVALID');
      }
    }catch(error){if(error instanceof BridgeError)throw error;throw new BridgeError('BRIDGE_STATE_INVALID');}
    try{return await operation();}finally{try{removeOwnedLock(root,mine);}catch{/* never mask the operation result */}}
  });
}
function writeExtension(root: string, state: Connection, bundle: ReturnType<typeof bundleFiles>, extraFiles=new Map<string,string>()): boolean {
  recoverExtensionSwap(root,state.extensionDirectory);
  const extension=extensionDirectory(root,state.extensionDirectory,true);
  const builtInNames=new Set(['worker.js','config.js','manifest.json']);
  for(const name of extraFiles.keys())if(builtInNames.has(name))throw new BridgeError('BRIDGE_BUILD_REQUIRED');
  const files = [
    ['worker.js',bundle.worker],
    ['config.js','const BRIDGE = '+JSON.stringify({url:'ws://127.0.0.1:'+state.port+'/browser',token:state.token})+';\n'],
    ['manifest.json',JSON.stringify({...bundle.manifest,key:state.publicKey},null,2)+'\n'],
    ...extraFiles,
  ];
  for(const [name,contents] of files)if(!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(name!)||typeof contents!=='string'||contents.length>2*1024*1024)throw new BridgeError('BRIDGE_BUILD_REQUIRED');
  const expectedNames=new Set(files.map(([name])=>name!));
  let changed=fs.readdirSync(extension).some(name=>!expectedNames.has(name));
  for (const [name,contents] of files) {
    const file=path.join(extension,name!);
    if (!exists(file) || privateRead(file,2*1024*1024) !== contents) { changed=true; break; }
  }
  if(!changed)return false;
  // Keep the watched unpacked-extension directory continuously present. Chrome can
  // otherwise observe the gap in a whole-directory swap and leave the extension
  // disabled in DISABLE_RELOAD state.
  const manifest=files.find(([name])=>name==='manifest.json')!;
  for(const [name,contents] of files){
    if(name==='manifest.json')continue;
    const file=path.join(extension,name!);
    if(!exists(file)||privateRead(file,2*1024*1024)!==contents)atomicExtensionWrite(file,contents!);
  }
  const manifestFile=path.join(extension,manifest[0]!);
  if(!exists(manifestFile)||privateRead(manifestFile,2*1024*1024)!==manifest[1])atomicExtensionWrite(manifestFile,manifest[1]!);
  for(const name of fs.readdirSync(extension)){
    if(expectedNames.has(name))continue;
    const candidate=path.join(extension,name),stat=fs.lstatSync(candidate);
    if(stat.isDirectory()&&!stat.isSymbolicLink())fs.rmSync(candidate,{recursive:true});
    else fs.unlinkSync(candidate);
  }
  return changed;
}
// Publish a complete connection once, even if concurrent setup generated another candidate.
function publishConnection(root: string, state: Connection): boolean {
  const target=path.join(root,'connection.json'), temp=target+'.'+randomBytes(8).toString('hex');
  try {
    fs.writeFileSync(temp,JSON.stringify(state)+'\n',{mode:0o600,flag:'wx'});
    try { fs.linkSync(temp,target); return true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; return false; }
  } finally { fs.rmSync(temp,{force:true}); }
}
export async function install(root: string, source?: string, profile?: string, bundleDir = path.join(repositoryRoot(),'dist/browser-extension'), extraFiles=new Map<string,string>(), options:{renderInstructions?:(context:{extension:string;extensionId:string;version:string})=>string}={}) {
  if (source !== undefined || profile !== undefined) requestContext(source ?? '',profile ?? '');
  outsideCheckout(root); const bundle=bundleFiles(bundleDir); directory(root,true);
  let created=false,migrated=false;
  const marker=path.join(root,transitionMarkerName);
  const updated=await withInstallLock(root,async()=>{
    if (!exists(path.join(root,'connection.json'))) {
      const candidates=source && profile ? [readLegacy(root,source,profile)] : legacyCandidates(root);
      if (candidates.length > 1) throw new BridgeError('BRIDGE_MIGRATION_REQUIRED');
      const legacy=candidates[0]; let next: Connection;
      if (legacy) {
        next={version:2,token:legacy.token,port:legacy.port,publicKey:legacy.publicKey,extensionId:legacy.extensionId,
          extensionDirectory:legacy.source+'/'+legacy.profile+'/extension'};
      } else {
        const key=generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'der'},privateKeyEncoding:{type:'pkcs8',format:'der'}});
        const publicKey=key.publicKey.toString('base64'); key.privateKey.fill(0);
        next={version:2,token:randomBytes(32).toString('hex'),port:await unusedPort(),publicKey,
          extensionId:extensionId(publicKey),extensionDirectory:'extension'};
      }
      extensionDirectory(root,next.extensionDirectory,true);
      const published=publishConnection(root,next);
      created=published && !legacy; migrated=published && !!legacy;
    }
    const pending=readDeviceConnectionRecord(root);recoverExtensionSwap(root,pending.extensionDirectory);
    const state=readDeviceConnection(root);
    if (source && profile && state.extensionDirectory !== source+'/'+profile+'/extension') throw new BridgeError('BRIDGE_MIGRATION_REQUIRED');
    return {state,changed:writeExtension(root,state,bundle,extraFiles)};
  },()=>{
    // A present 1.0 transition marker, valid or malformed and in any phase, owns the
    // creation/publication decision. Refuse before the canonical mkdir lock or any other
    // filesystem mutation; the deliberate installer may then resume the transaction.
    try{if(fs.lstatSync(marker,{throwIfNoEntry:false}))throw new BridgeError('BRIDGE_STATE_INVALID');}
    catch(error){if(error instanceof BridgeError)throw error;throw new BridgeError('BRIDGE_STATE_INVALID');}
  });
  const {state,changed}=updated;
  const extension=extensionDirectory(root,state.extensionDirectory);
  const instructions=path.join(root,'instructions.txt');
  const manifestVersion=bundle.manifest.version as string;
  atomicWrite(instructions,options.renderInstructions?options.renderInstructions({extension,extensionId:state.extensionId,version:manifestVersion}):`Install ${bundle.manifest.name} once in the intended ordinary Chrome profile on this device.\n`+
    'Open chrome://extensions, enable Developer mode, choose Load unpacked.\n'+
    'Use Command+Shift+G on macOS to select this folder:\n'+extension+'\n'+
    'One extension serves all requested account aliases. Each command selects its source/profile.\n'+
    'Keep Chrome running for background operations. The agent runs setup and commands.\n'+
    'Do not copy connection files to another device; run repository setup there.\n'+
    'Code updates may require Chrome Reload; normal repeated commands do not.\n');
  return {created,migrated,changed,extension,instructions};
}
