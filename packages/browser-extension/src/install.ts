import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {createHash, createPublicKey, generateKeyPairSync, randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {BridgeError} from './errors.js';
import {requestContext, exactKeys} from './protocol.js';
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
function extensionDirectory(root: string, relative: string, create = false, installed = false): string {
  if (!/^(?:extension|delta\/[a-z0-9_-]{1,32}\/extension)$/.test(relative)) throw new BridgeError('BRIDGE_STATE_INVALID');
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
function readDeviceConnectionRecord(root:string):Connection {
  const file=path.join(root,'connection.json');
  if (!exists(file)) throw new BridgeError('BRIDGE_SETUP_REQUIRED');
  let value: unknown;
  try { value=JSON.parse(privateRead(file)); } catch { throw new BridgeError('BRIDGE_STATE_INVALID'); }
  if (!exactKeys(value,['version','token','port','publicKey','extensionId','extensionDirectory']) ||
      value.version !== 2 || !validIdentity(value) || typeof value.extensionDirectory !== 'string') throw new BridgeError('BRIDGE_STATE_INVALID');
  return value as unknown as Connection;
}
export function readDeviceConnection(root: string): Connection {
  outsideCheckout(root); directory(root);const value=readDeviceConnectionRecord(root);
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
    if (!/^[a-z0-9_-]{1,32}$/.test(profile)) continue;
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
  if(!/^(?:extension|delta\/[a-z0-9_-]{1,32}\/extension)$/.test(relative))throw new BridgeError('BRIDGE_STATE_INVALID');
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
// Crash-recoverable install lock (N9a-3 fix 1, lease on acquisition only).
// The lock directory and its owner file appear together: the owner is written inside
// a private temp directory that is then renamed onto the lock path, so no writer using
// this helper can leave an ownerless lock. Older helpers (mkdir, then write owner) can;
// their leftovers are recovered without ever reclaiming a live contender:
// - an empty lock directory is replaced by the rename itself (a live old-style contender
//   then fails its exclusive owner write and reports busy);
// - an empty owner file is reclaimed only after it has stayed empty for the grace period;
// - a numeric owner is reclaimed only when kill(pid, 0) reports ESRCH.
// Reclaim and release move the lock aside first and verify its owner before removal, so
// a lock that changed hands meanwhile is put back, never deleted.
const installLockName='.extension-install-lock',installLockTemp=/^\.extension-install-lock\.[a-f0-9]{16}$/;
export const installLockGraceMs=2000;
type LockOwner={kind:'pid';value:string}|{kind:'empty'}|{kind:'missing'};
function readLockOwner(dir:string):LockOwner{
  directory(dir);
  const file=path.join(dir,'owner');
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  if(!stat)return {kind:'missing'};
  if(stat.isFile()&&!stat.isSymbolicLink()&&stat.size===0&&(stat.mode&0o777)===0o600)return {kind:'empty'};
  const value=privateRead(file,32);
  if(!/^[1-9]\d{0,9}$/.test(value))throw new BridgeError('BRIDGE_STATE_INVALID');
  return {kind:'pid',value};
}
const sameOwner=(a:LockOwner,b:LockOwner)=>a.kind===b.kind&&(a.kind!=='pid'||a.value===(b as {value:string}).value);
function lockAge(dir:string,owner:LockOwner):number{
  const file=owner.kind==='missing'?dir:path.join(dir,'owner');
  return Date.now()-fs.lstatSync(file).mtimeMs;
}
function ownerAlive(value:string):boolean{
  try{process.kill(Number(value),0);return true;}catch(error){return (error as NodeJS.ErrnoException).code!=='ESRCH';}
}
function reclaimable(dir:string,owner:LockOwner):boolean{
  if(owner.kind==='pid')return !ownerAlive(owner.value);
  return lockAge(dir,owner)>=installLockGraceMs;
}
/** Move `from` aside and delete it only if its owner is still `expected`; otherwise restore it. */
function removeVerified(root:string,from:string,expected:LockOwner):boolean{
  const tomb=path.join(root,installLockName+'.'+randomBytes(8).toString('hex'));
  try{fs.renameSync(from,tomb);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return false;throw error;}
  let current:LockOwner|undefined;
  try{current=readLockOwner(tomb);}catch{current=undefined;}
  if(current&&sameOwner(current,expected)){fs.rmSync(tomb,{recursive:true});return true;}
  try{fs.renameSync(tomb,from);}catch{/* the path was taken again; leave the moved lock for inspection */}
  return false;
}
function removeStaleLockTemps(root:string):void{
  for(const name of fs.readdirSync(root)){
    if(!installLockTemp.test(name))continue;
    const dir=path.join(root,name);
    try{const owner=readLockOwner(dir);if(reclaimable(dir,owner))removeVerified(root,dir,owner);}catch{/* a malformed temp stays; it never blocks acquisition */}
  }
}
export function withInstallLock<T>(root:string,operation:()=>T):T{
  const lock=path.join(root,installLockName),mine:LockOwner={kind:'pid',value:String(process.pid)};
  const acquire=()=>{
    const temp=path.join(root,installLockName+'.'+randomBytes(8).toString('hex'));
    fs.mkdirSync(temp,{mode:0o700});
    try{
      fs.chmodSync(temp,0o700);
      fs.writeFileSync(path.join(temp,'owner'),mine.value,{mode:0o600,flag:'wx'});
      try{fs.renameSync(temp,lock);return true;}
      catch(error){const code=(error as NodeJS.ErrnoException).code;if(code==='EEXIST'||code==='ENOTEMPTY'||code==='ENOTDIR'||code==='EISDIR')return false;throw error;}
    }finally{fs.rmSync(temp,{recursive:true,force:true});}
  };
  try{
    removeStaleLockTemps(root);
    if(!acquire()){
      const owner=readLockOwner(lock);
      if(!reclaimable(lock,owner))throw new BridgeError('PROFILE_BUSY');
      if(!removeVerified(root,lock,owner)||!acquire())throw new BridgeError('PROFILE_BUSY');
    }
  }catch(error){if(error instanceof BridgeError)throw error;throw new BridgeError('BRIDGE_STATE_INVALID');}
  try{return operation();}finally{try{removeVerified(root,lock,mine);}catch{/* never mask the operation result */}}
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
  const updated=withInstallLock(root,()=>{
    const pending=readDeviceConnectionRecord(root);recoverExtensionSwap(root,pending.extensionDirectory);
    const state=readDeviceConnection(root);
    if (source && profile && state.extensionDirectory !== source+'/'+profile+'/extension') throw new BridgeError('BRIDGE_MIGRATION_REQUIRED');
    return {state,changed:writeExtension(root,state,bundle,extraFiles)};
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
