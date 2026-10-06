import fs from 'node:fs';
import path from 'node:path';
import {profilesDir} from '../../flight-harness/src/config.js';
import {withProfileLock} from '../../flight-harness/src/profile-lock.js';
import {FlightError} from '../../flight-harness/src/errors.js';
import {isHotelSource} from './sources.js';
export const profilesRoot=profilesDir;
export {HotelError} from './errors.js';
import {HotelError} from './errors.js';
export function validate(source: string | undefined, profile: string | undefined): asserts profile is string {
  if (!isHotelSource(source) || !profile || !/^[a-z0-9_-]{1,32}$/.test(profile)) throw new HotelError('INVALID_INPUT');
}
export class Sessions {
  constructor(readonly root = profilesRoot) {}
  directory(source: string, profile: string): string {
    validate(source, profile);
    return path.join(this.root, source, profile);
  }
  private safe(directory: string): void {
    for (let current = directory;; current = path.dirname(current)) {
      const stat = fs.lstatSync(current, {throwIfNoEntry: false});
      if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) throw new HotelError('PROFILE_MISMATCH');
      if (current === this.root) break;
    }
  }
  ensure(source: string, profile: string, importing=false): string {
    const directory = this.directory(source, profile);
    this.safe(directory);
    fs.mkdirSync(directory, {recursive: true, mode: 0o700});
    for (const item of [this.root, path.dirname(directory), directory]) fs.chmodSync(item, 0o700);
    const binding = path.join(directory, '.harness-profile.json');
    if (fs.existsSync(binding)) {
      try {
        if (fs.lstatSync(binding).isSymbolicLink()) throw Error();
        const value = JSON.parse(fs.readFileSync(binding, 'utf8'));
        if (value.source !== source || value.profile !== profile || value.version !== 1) throw Error();
      } catch { throw new HotelError('PROFILE_MISMATCH'); }
    } else fs.writeFileSync(binding, JSON.stringify({version: 1, source, profile}), {flag: 'wx', mode: 0o600});
    return directory;
  }
  list(source: string): string[] {
    if (!isHotelSource(source)) throw new HotelError('INVALID_INPUT');
    const directory = path.join(this.root, source);
    this.safe(directory);
    if (!fs.existsSync(directory)) return [];
    return fs.readdirSync(directory, {withFileTypes: true})
      .filter(entry => entry.isDirectory() && /^[a-z0-9_-]{1,32}$/.test(entry.name)).map(entry => entry.name).sort();
  }
  async locked<T>(source: string, profile: string, work: (directory: string) => Promise<T>): Promise<T> {
    const directory = this.ensure(source, profile);
    try{return await withProfileLock(this.root,source,profile,async()=>{
      this.ensure(source,profile);
      return work(directory);
    });}catch(error){if(error instanceof FlightError)throw new HotelError(error.code==='PROFILE_BUSY'?'PROFILE_BUSY':error.code==='INVALID_INPUT'?'PROFILE_MISMATCH':'BROWSER_ERROR');throw error;}
  }
}
