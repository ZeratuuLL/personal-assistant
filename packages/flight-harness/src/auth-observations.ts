import fs from 'node:fs';
import path from 'node:path';
import {profilesDir} from './config.js';
import {requireSource, type SourceName} from './sources.js';
import {validateProfileName} from './profile.js';
import {exitCodes, type ErrorCode} from './errors.js';

// Append-only evidence, never a cached healthy flag. No account/page/storage data.
export function recordAuthObservation(source: SourceName, profile: string,
  operation: 'auth-check' | 'auth-login', result: 'authenticated' | ErrorCode,
  root = profilesDir): boolean {
  try {
    requireSource(source); validateProfileName(profile);
    if (result !== 'authenticated' && !Object.hasOwn(exitCodes, result)) return false;
    const stat = fs.lstatSync(root);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
    const fd = fs.openSync(path.join(root, '.auth-observations.jsonl'),
      fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW, 0o600);
    try {
      const info = fs.fstatSync(fd);
      if (!info.isFile() || info.uid !== process.getuid?.()) return false;
      fs.fchmodSync(fd, 0o600);
      fs.writeSync(fd, JSON.stringify({at: new Date().toISOString(), source, profile, operation, result}) + '\n');
    } finally { fs.closeSync(fd); }
    return true;
  } catch { return false; }
}
