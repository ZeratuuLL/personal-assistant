// Import this before anything from ../src in a test that runs the CLI or a log writer
// in this process. It gives the test process its own HOME, so run logs and any other
// home-relative state stay out of the device's real application folder. The installer
// and the binding readers refuse state inside a checkout, so the HOME and the scratch
// folders live in the application folder's .test-scratch, never the system temp folder.
// Each is removed when the process exits; no sibling is touched.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';

export const realHome = os.homedir();
export const scratchRoot = path.join(realHome, 'Library', 'Application Support', 'Personal Assistant', '.test-scratch');
export const isolatedHome = path.join(scratchRoot, 'home-' + process.pid + '-' + randomBytes(4).toString('hex'));
fs.mkdirSync(isolatedHome, {recursive: true});
process.env.HOME = isolatedHome;
process.on('exit', () => fs.rmSync(isolatedHome, {recursive: true, force: true}));
// A private scratch folder for one test, in place of the system temp folder.
export function scratch(name: string): string {
  const directory = path.join(scratchRoot, name + '-' + process.pid + '-' + randomBytes(4).toString('hex'));
  fs.mkdirSync(directory, {recursive: true});
  process.on('exit', () => fs.rmSync(directory, {recursive: true, force: true}));
  return directory;
}
