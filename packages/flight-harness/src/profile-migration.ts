import fs from 'node:fs';
import path from 'node:path';
import { ProfileStore, validateProfileName, profiles } from './profile.js';
import { withProfileLock } from './profile-lock.js';
import { requireSource, type SourceName } from './sources.js';
import { FlightError } from './errors.js';

// Copy a stopped, explicitly selected legacy profile. Preserve the original until
// source authentication is verified at the new path; never merge destinations.
export async function migrateProfile(source: SourceName, name: string, from: string,
  destination: ProfileStore = profiles): Promise<void> {
  requireSource(source); validateProfileName(name);
  if (!path.isAbsolute(from)) throw new FlightError('INVALID_INPUT');
  const legacy = new ProfileStore(from);
  const original = legacy.require(source, name);
  const target = destination.directory(source, name);
  if (target.startsWith(original + path.sep) || path.resolve(from) === path.resolve(destination.root)) throw new FlightError('INVALID_INPUT');
  await legacy.withLock(source, name, async () => {
    const guard = path.join(original, '.harness-lock');
    try { fs.mkdirSync(guard, {mode: 0o700}); }
    catch { throw new FlightError('PROFILE_BUSY'); }
    try {
      // Chrome's process lock is separate from the harness lock. Be conservative
      // even if it might be stale: migration must not copy a running database.
      if (fs.lstatSync(path.join(original, 'SingletonLock'), {throwIfNoEntry: false}))
        throw new FlightError('PROFILE_BUSY');
      await withProfileLock(destination.root, source, name, async () => {
        if (fs.lstatSync(target, {throwIfNoEntry: false})) throw new FlightError('PROFILE_ALREADY_EXISTS');
        const parent = path.dirname(target);
        const stat = fs.lstatSync(parent, {throwIfNoEntry: false});
        if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw new FlightError('INVALID_INPUT');
        fs.mkdirSync(parent, {recursive: true, mode: 0o700});
        fs.chmodSync(parent, 0o700);
        const staging = fs.mkdtempSync(path.join(parent, '.migration-'));
        try {
          fs.cpSync(original, staging, {recursive: true, errorOnExist: true, force: false,
            filter: candidate => candidate !== guard});
          fs.chmodSync(staging, 0o700);
          fs.writeFileSync(path.join(staging, '.harness-profile.json'),
            JSON.stringify({version: 1, source, profile: name}), {mode: 0o600});
          fs.renameSync(staging, target);
        } catch (error) {
          fs.rmSync(staging, {recursive: true, force: true});
          throw error;
        }
      });
    } finally { fs.rmdirSync(guard); }
  });
}
