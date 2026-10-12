// Import this module FIRST in any legacy characterization test. It replaces HOME
// with a fresh private temporary directory before any module that derives a path
// from os.homedir() is evaluated, so no test can reach the everyday installation,
// the Chrome profile, native-messaging manifests, the signed worker or the real
// hotel connection roots.
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const realHome = os.homedir();
// The profile lock helper runs `uv run --no-sync`. Under a fresh HOME uv has no managed Python, so the first run
// downloads one (9-20 s, network dependent) and fails fast when the download fails; the lock helper only waits 15 s.
// The caller's HOME may already be a fresh directory (root-gate.sh), so ask uv under the account's own home.
// Point uv at the real, read-only Python installs and forbid downloads so the lock never depends on the network.
if (!process.env.UV_PYTHON_INSTALL_DIR) {
    try {
        const dir = execFileSync('uv', ['python', 'dir'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: {...process.env, HOME: os.userInfo().homedir}}).trim();
        if (dir && fs.statSync(dir).isDirectory()) process.env.UV_PYTHON_INSTALL_DIR = dir;
    } catch { /* uv or its Python directory is unavailable: keep uv's defaults */ }
}
if (process.env.UV_PYTHON_INSTALL_DIR) process.env.UV_PYTHON_DOWNLOADS = 'never';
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
