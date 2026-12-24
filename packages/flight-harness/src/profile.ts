import { requireSource } from "./sources.js";
import fs from "node:fs";
import path from "node:path";
import { profilesDir, legacyProfilesDir } from "./config.js";
import { withProfileLock } from './profile-lock.js';
import { FlightError } from "./errors.js";
import { flightTrace, errorSlug, elapsed } from "./flight-trace.js";
import type { ProviderName } from "./types.js";

// 1-32 characters: segments of a-z, 0-9, _ or -, joined by single dots (never leading, trailing or doubled).
const PROFILE_PATTERN = /^(?=.{1,32}$)[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/;
export function validateProfileName(name: string): string {
  if (!PROFILE_PATTERN.test(name)) throw new FlightError("INVALID_INPUT");
  return name;
}
export interface ProfileBinding {
  version: 1; source: ProviderName; profile: string;
}
export class ProfileStore {
  constructor(readonly root = profilesDir) {}
  private providerDirectory(provider: ProviderName): string {
    requireSource(provider);
    return path.join(this.root, provider);
  }
  directory(provider: ProviderName, name: string): string {
    return path.join(this.providerDirectory(provider), validateProfileName(name));
  }
  private checkParents(dir: string): void {
    for (let current = dir; ; current = path.dirname(current)) {
      if (fs.existsSync(current) || fs.lstatSync(current, { throwIfNoEntry: false })) {
        const stat = fs.lstatSync(current);
        if (stat.isSymbolicLink() || !stat.isDirectory()) throw new FlightError("INVALID_INPUT");
      }
      // macOS /tmp and /var are system symlinks: only inspect our owned subtree.
      if (current === this.root || path.dirname(current) === current) break;
    }
  }
  list(provider: ProviderName): string[] {
    const dir = this.providerDirectory(provider);
    this.checkParents(dir);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter(e => e.isDirectory() && PROFILE_PATTERN.test(e.name)).map(e => e.name).sort();
  }
  create(provider: ProviderName, name: string): void {
    const dir = this.directory(provider, name);
    this.checkParents(dir);
    if (!fs.existsSync(dir)) this.checkLegacy(provider, name);
    if (fs.existsSync(dir)) this.readBinding(provider, name, dir);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const entry of [this.root, this.providerDirectory(provider), dir]) fs.chmodSync(entry, 0o700);
    const file = path.join(dir, ".harness-profile.json");
    if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify({version:1,source:provider,profile:name,}), {mode:0o600,flag:"wx"});
  }
  require(provider: ProviderName, name: string): string {
    const dir = this.directory(provider, name);
    this.checkParents(dir);
    if (!fs.existsSync(dir)) {
      this.checkLegacy(provider, name);
      throw new FlightError("PROFILE_NOT_FOUND");
    }
    this.readBinding(provider, name, dir);
    return dir;
  }
  private checkLegacy(provider: ProviderName, name: string): void {
    if (this.root === profilesDir && fs.existsSync(path.join(legacyProfilesDir, provider, name)))
      throw new FlightError('PROFILE_MIGRATION_REQUIRED');
  }
  private readBinding(source: ProviderName, profile: string, dir: string): ProfileBinding {
    const file = path.join(dir, '.harness-profile.json');
    if (!fs.existsSync(file)) return {version:1,source,profile};
    try {
      if (fs.lstatSync(file).isSymbolicLink()) throw Error();
      const value = JSON.parse(fs.readFileSync(file,'utf8'));
      if (value.version !== 1 || value.source !== source || value.profile !== profile) throw Error();
      return {version:1,source,profile};
    } catch { throw new FlightError('PROFILE_SOURCE_MISMATCH'); }
  }
  binding(source: ProviderName, profile: string): ProfileBinding {
    return this.readBinding(source, profile, this.require(source, profile));
  }
  async withLock<T>(provider: ProviderName, name: string, work: (directory: string, assertHeld?: () => void) => Promise<T>): Promise<T> {
    this.require(provider, name);
    const started = performance.now();
    let held = false;
    flightTrace('admission', 'profile-lock', 'start', {source: provider});
    try {
      const value = await withProfileLock(this.root, provider, name, async assertHeld => {
        const dir = this.require(provider, name);
        // An old-version process may still own this unversioned directory.
        // Never guess that a legacy owner is dead.
        if (fs.lstatSync(path.join(dir, '.harness-lock'), {throwIfNoEntry: false}))
          throw new FlightError('PROFILE_BUSY');
        held = true;
        flightTrace('admission', 'profile-lock', 'end', {source: provider, outcome: 'completed', dur: elapsed(started)});
        // The saved profile's admission grant (T1). A held lock is refused at once and
        // never waited for, so a granted lock is always uncontended.
        flightTrace('admission', 'grant', 'start', {source: provider, lane: 'profile', cause: 'uncontended'});
        return work(dir, assertHeld);
      });
      flightTrace('admission', 'grant', 'end', {source: provider, lane: 'profile', outcome: 'completed'});
      return value;
    } catch (error) {
      if (!held) flightTrace('admission', 'profile-lock', 'end', {source: provider, outcome: 'refused', error: errorSlug(error), dur: elapsed(started)});
      else flightTrace('admission', 'grant', 'end', {source: provider, lane: 'profile', outcome: 'failed', error: errorSlug(error)});
      throw error;
    }
  }
  async remove(provider: ProviderName, name: string, confirmed: boolean, beforeRemove?: () => void): Promise<void> {
    if (!confirmed) throw new FlightError("INVALID_INPUT");
    // Hold the lock while removing contents; never remove another process's lock.
    await this.withLock(provider, name, async dir => {
      beforeRemove?.();
      fs.rmSync(dir, {recursive: true});
    });
  }
}
export const profiles = new ProfileStore();
