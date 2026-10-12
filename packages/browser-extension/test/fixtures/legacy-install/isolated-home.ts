// Import this module FIRST in any legacy characterization test. It replaces HOME
// with a fresh private temporary directory before any module that derives a path
// from os.homedir() is evaluated, so no test can reach the everyday installation,
// the Chrome profile, native-messaging manifests, the signed worker or the real
// hotel connection roots.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const realHome = os.homedir();
export const isolatedHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-legacy-home-')));
fs.chmodSync(isolatedHome, 0o700);
process.env.HOME = isolatedHome;
if (os.homedir() !== isolatedHome || isolatedHome === realHome) throw new Error('HOME isolation failed');
process.once('exit', () => fs.rmSync(isolatedHome, {recursive: true, force: true}));

/** Throws unless `file` is inside the isolated HOME or another temporary directory. */
export function assertIsolated(file: string): void {
    const tmp = fs.realpathSync(os.tmpdir());
    const resolved = path.resolve(file);
    if (!(resolved.startsWith(isolatedHome + path.sep) || resolved.startsWith(tmp + path.sep) || resolved.startsWith(os.tmpdir() + path.sep)))
        throw new Error('Refusing a path outside temporary roots: ' + resolved);
}
