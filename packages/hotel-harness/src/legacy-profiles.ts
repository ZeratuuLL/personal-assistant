import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
function findRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  while (path.dirname(dir) !== dir) {
    const manifest = path.join(dir, 'package.json');
    if (fs.existsSync(manifest) && JSON.parse(fs.readFileSync(manifest, 'utf8')).name === 'personal-assistant') return dir;
    dir = path.dirname(dir);
  }
  throw Error('Repository root not found');
}
// Read only to detect or explicitly import an old checkout-local profile.
// Current profiles, bindings and caches use the shared device profile root.
export const legacyProfilesRoot = path.join(findRoot(), '.data', 'hotels');
