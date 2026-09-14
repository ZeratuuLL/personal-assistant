// Preserve the familiar raw launcher while requiring the shared profile boundary.
// OAuth/credential handling lives in packages/google_workspace; arguments are
// passed as an array, never evaluated by a shell.
import {spawnSync} from 'node:child_process';
import {realpathSync} from 'node:fs';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {resolve, dirname} from 'node:path';

export function main(args) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const result = spawnSync(resolve(root, 'bin/google'), ['raw', ...args], {stdio: 'inherit'});
  if (result.error) {
    console.error('GOOGLE_LAUNCH_FAILED: Could not start the profile-aware Google tool. Check uv and repository setup.');
    return 1;
  }
  return result.status ?? 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
