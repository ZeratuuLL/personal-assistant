import fs from 'node:fs';
import path from 'node:path';
import {profilesDir} from '../../flight-harness/src/config.js';
import {withProfileLock} from '../../flight-harness/src/profile-lock.js';
import {FlightError} from '../../flight-harness/src/errors.js';
import {hotelBridgeNamespace,hotelBridgeRoot} from '../../hotel-state/src/bridge.js';
import {hotelProfilePattern,isHotelSource,validateHotelProfile as validate} from './sources.js';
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
export class Sessions {
  constructor(readonly root = profilesRoot) {}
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
      if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) throw new HotelError('PROFILE_MISMATCH');
      if (current === this.root) break;
    }
  }
  ensure(source: string, profile: string): string {
    const directory = this.directory(source, profile);
    this.safe(directory);
    fs.mkdirSync(directory, {recursive: true, mode: 0o700});
    for (const item of [this.root, path.dirname(directory), directory]) fs.chmodSync(item, 0o700);
    if (!this.marked(directory, source, profile)) fs.writeFileSync(path.join(directory, '.harness-profile.json'), JSON.stringify({version: 1, source, profile}), {flag: 'wx', mode: 0o600});
    return directory;
  }
  /** Whether the directory holds its profile marker. A marker that is a symlink, unreadable or names
   * another source or profile is PROFILE_MISMATCH. */
  private marked(directory: string, source: string, profile: string): boolean {
    const binding = path.join(directory, '.harness-profile.json');
    if (!fs.existsSync(binding)) return false;
    try {
      if (fs.lstatSync(binding).isSymbolicLink()) throw Error();
      const value = JSON.parse(fs.readFileSync(binding, 'utf8'));
      if (value.source !== source || value.profile !== profile || value.version !== 1) throw Error();
    } catch { throw new HotelError('PROFILE_MISMATCH'); }
    return true;
  }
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
    return fs.readdirSync(directory, {withFileTypes: true})
      .filter(entry => entry.isDirectory() && hotelProfilePattern.test(entry.name)).map(entry => entry.name).sort();
  }
  async locked<T>(source: string, profile: string, work: (directory: string) => Promise<T>): Promise<T> {
    const directory = this.ensure(source, profile);
    try{return await withProfileLock(this.root,source,profile,async()=>{
      this.ensure(source,profile);
      return work(directory);
    });}catch(error){if(error instanceof FlightError)throw new HotelError(error.code==='PROFILE_BUSY'?'PROFILE_BUSY':error.code==='INVALID_INPUT'?'PROFILE_MISMATCH':'BROWSER_ERROR');throw error;}
  }
}
