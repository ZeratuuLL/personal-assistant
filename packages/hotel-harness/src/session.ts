import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {profilesDir} from '../../flight-harness/src/config.js';
import {withProfileLock} from '../../flight-harness/src/profile-lock.js';
import {FlightError} from '../../flight-harness/src/errors.js';
import {hotelBridgeNamespace,hotelBridgeRoot} from '../../hotel-state/src/bridge.js';
import {hotelProfilePattern,isChainSource,isHotelSource,validateHotelProfile as validate} from './sources.js';
export const profilesRoot=profilesDir;
export {HotelError} from './errors.js';
import {HotelError} from './errors.js';
export { validateHotelProfile as validate } from './sources.js';
/** A provider source, or the neutral `hotels` namespace that owns the one Hotels extension
 * connection every provider profile of the same name uses. */
function validateNamespace(source:string,profile:string):void{
  if(source!==hotelBridgeNamespace)return validate(source,profile);
  if(!hotelProfilePattern.test(profile))throw new HotelError('INVALID_INPUT');
}
export interface ProfileSelection {
  readonly source: string;
  readonly requested: string;
  /** The unchanged directory, credential and native-lock key. */
  readonly profile: string;
  readonly canonicalAlias: string;
  readonly directoryIdentity?: string;
}
const aliased = (source:string) => source===hotelBridgeNamespace || isHotelSource(source)&&isChainSource(source);
export class Sessions {
  constructor(readonly root = profilesRoot, private readonly selection?:ProfileSelection) {}
  /** Public selection happens once. Pinned sessions recheck it at existing lock boundaries. */
  select(source:string, requested:string):ProfileSelection {
    validateNamespace(source,requested);
    if(!aliased(source))return Object.freeze({source,requested,profile:requested,canonicalAlias:requested});
    const directory=path.join(this.root,source);
    this.safe(directory);
    const entries=fs.existsSync(directory)?fs.readdirSync(directory,{withFileTypes:true}).filter(entry=>hotelProfilePattern.test(entry.name)):[];
    // Files and symlinks are occupied names, never candidate profiles to inspect.
    // An unrelated unsafe sibling must not make a healthy account unavailable.
    if(entries.some(entry=>entry.name===requested&&!entry.isDirectory()))throw new HotelError('PROFILE_MISMATCH');
    const records=entries.filter(entry=>entry.isDirectory()).map(entry=>{
      const target=this.directory(source,entry.name);
      this.safe(target);
      const stat=fs.lstatSync(target);
      const marker=this.marker(target,source,entry.name);
      return {profile:entry.name,canonicalAlias:marker?.value.canonicalAlias??entry.name,directoryIdentity:`${stat.dev}:${stat.ino}`};
    });
    const names=new Map(entries.map(entry=>[entry.name,entry.name]));
    for(const record of records)for(const name of new Set([record.profile,record.canonicalAlias])){
      if(names.has(name)&&names.get(name)!==record.profile)throw new HotelError('PROFILE_MISMATCH');
      names.set(name,record.profile);
    }
    const record=records.find(record=>record.profile===names.get(requested));
    return Object.freeze({source,requested,...record??{profile:requested,canonicalAlias:requested}});
  }
  pinned(selection:ProfileSelection):Sessions {
    // Keep the caller's Sessions implementation (including injected lock observation).
    return Object.create(this,{selection:{value:selection}}) as Sessions;
  }
  assertSelection(selection:ProfileSelection):void {
    const current=this.select(selection.source,selection.requested);
    if(current.profile!==selection.profile || current.canonicalAlias!==selection.canonicalAlias ||
      selection.directoryIdentity!==undefined&&current.directoryIdentity!==selection.directoryIdentity)throw new HotelError('PROFILE_MISMATCH');
  }
  private checkSelection(source:string,profile:string):void {
    if(this.selection){
      if(this.selection.source!==source||this.selection.profile!==profile)throw new HotelError('PROFILE_MISMATCH');
      this.assertSelection(this.selection);
    }
  }
  /** Operator-only name change: no profile creation, enrollment, directory or credential rename. */
  async renameAlias(source:string,requested:string,canonicalAlias:string):Promise<void> {
    validateNamespace(source,requested);validateNamespace(source,canonicalAlias);
    if(!aliased(source))throw new HotelError('INVALID_INPUT');
    const selected=this.select(source,requested),directory=this.directory(source,selected.profile);
    if(!selected.directoryIdentity)throw new HotelError('PROFILE_MISMATCH');
    const before=this.marker(directory,source,selected.profile);
    if(!before)throw new HotelError('PROFILE_MISMATCH');
    // The alias-name lock also serializes a concurrent profile creation with this reservation.
    const names=[...new Set([selected.profile,canonicalAlias])].sort();
    const leases:(()=>void)[]=[];
    const assertHeld=()=>{for(const lease of leases)lease();};
    const write=async()=>{
      assertHeld();
      this.assertSelection(selected);
      const claimed=this.select(source,canonicalAlias);
      if(claimed.directoryIdentity&&claimed.profile!==selected.profile)throw new HotelError('PROFILE_MISMATCH');
      const current=this.marker(directory,source,selected.profile);
      if(!current||!current.bytes.equals(before.bytes))throw new HotelError('PROFILE_MISMATCH');
      if(current.value.canonicalAlias===canonicalAlias)return;
      const file=path.join(directory,'.harness-profile.json'),pending=file+'.'+randomUUID();
      const bytes=Buffer.from(JSON.stringify({...current.value,canonicalAlias}));
      if(bytes.length>4096)throw new HotelError('PROFILE_MISMATCH');
      try{
        const fd=fs.openSync(pending,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL,0o600);
        try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
        this.assertSelection(selected);
        if(!this.marker(directory,source,selected.profile)?.bytes.equals(before.bytes))throw new HotelError('PROFILE_MISMATCH');
        assertHeld();
        fs.renameSync(pending,file);
        const fdDirectory=fs.openSync(directory,fs.constants.O_RDONLY);
        try{fs.fsyncSync(fdDirectory);}finally{fs.closeSync(fdDirectory);}
      }finally{fs.rmSync(pending,{force:true});}
    };
    const lock=(index:number):Promise<void>=>index===names.length?write():withProfileLock(this.root,source,names[index]!,async lease=>{
      leases.push(lease);
      try{assertHeld();await lock(index+1);}finally{leases.pop();}
    });
    try{await lock(0);}catch(error){this.lockError(error);}
  }
  directory(source: string, profile: string): string {
    validateNamespace(source, profile);
    return path.join(this.root, source, profile);
  }
  /** `<root>/hotels/<profile>/.hotel-browser-bridge`, shared by every provider's same-name profile. */
  bridgeRoot(profile: string): string {
    validateNamespace(hotelBridgeNamespace, profile);
    return hotelBridgeRoot(this.root, profile);
  }
  private safe(directory: string): void {
    for (let current = directory;; current = path.dirname(current)) {
      const stat = fs.lstatSync(current, {throwIfNoEntry: false});
      if (stat && (stat.isSymbolicLink() || !stat.isDirectory() || stat.uid!==process.getuid?.())) throw new HotelError('PROFILE_MISMATCH');
      if (current === this.root) break;
    }
  }
  ensure(source: string, profile: string): string {
    this.checkSelection(source,profile);
    const directory = this.directory(source, profile);
    this.safe(directory);
    fs.mkdirSync(directory, {recursive: true, mode: 0o700});
    for (const item of [this.root, path.dirname(directory), directory]) fs.chmodSync(item, 0o700);
    if (!this.marked(directory, source, profile)) fs.writeFileSync(path.join(directory, '.harness-profile.json'), JSON.stringify({version: 1, source, profile}), {flag: 'wx', mode: 0o600});
    return directory;
  }
  /** Whether the directory holds its profile marker. A marker that is a symlink, unreadable or names
   * another source or profile is PROFILE_MISMATCH. */
  private marker(directory:string,source:string,profile:string):{value:Record<string,any>;bytes:Buffer}|undefined {
    const file=path.join(directory,'.harness-profile.json');
    if(!fs.lstatSync(file,{throwIfNoEntry:false}))return undefined;
    try{
      const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
      try{
        const stat=fs.fstatSync(fd);
        if(!stat.isFile()||stat.uid!==process.getuid?.()||stat.size>4096)throw Error();
        const bytes=fs.readFileSync(fd),value=JSON.parse(bytes.toString('utf8'));
        if(!value||Array.isArray(value)||value.version!==1||value.source!==source||value.profile!==profile ||
          aliased(source)&&value.canonicalAlias!==undefined&&(typeof value.canonicalAlias!=='string'||!hotelProfilePattern.test(value.canonicalAlias)))throw Error();
        return {value,bytes};
      }finally{fs.closeSync(fd);}
    }catch{throw new HotelError('PROFILE_MISMATCH');}
  }
  private marked(directory:string,source:string,profile:string):boolean {return this.marker(directory,source,profile)!==undefined;}
  /** Read-only: whether this profile was set up, i.e. `<root>/<source>/<profile>` is a real directory
   * holding its marker. Nothing is created, repaired or locked. */
  exists(source: string, profile: string): boolean {
    const directory = this.directory(source, profile);
    this.safe(directory);
    return this.marked(directory, source, profile);
  }
  list(source: string): string[] {
    if (!isHotelSource(source)) throw new HotelError('INVALID_INPUT');
    const directory = path.join(this.root, source);
    this.safe(directory);
    if (!fs.existsSync(directory)) return [];
    const names=fs.readdirSync(directory, {withFileTypes: true}).filter(entry => entry.isDirectory() && hotelProfilePattern.test(entry.name)).map(entry => entry.name);
    return names.map(name=>aliased(source)?this.select(source,name).canonicalAlias:name).sort();
  }
  async locked<T>(source: string, profile: string, work: (directory: string) => Promise<T>): Promise<T> {
    const directory = this.directory(source, profile);
    this.checkSelection(source,profile);this.safe(directory);
    try{return await withProfileLock(this.root,source,profile,async()=>{
      this.ensure(source,profile);
      return work(directory);
    });}catch(error){return this.lockError(error);}
  }
  private lockError(error:unknown):never {
    if(error instanceof FlightError)throw new HotelError(error.code==='PROFILE_BUSY'?'PROFILE_BUSY':error.code==='INVALID_INPUT'?'PROFILE_MISMATCH':'BROWSER_ERROR');
    throw error;
  }
}
