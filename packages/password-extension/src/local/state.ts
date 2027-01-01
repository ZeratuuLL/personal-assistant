/** The password side's private folder. Everything in it is found from the home directory at the time
 * of the call, which is how the repository's tests point it elsewhere.
 *
 *     installation.json   token, ports, the extension's public key and ID, the pairing
 *     sites.json          the sites that are on (`switch.ts`)
 *     extension/          the folder Chrome loads
 */
import {createHash, randomBytes} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {connection} from '../protocol.js';
import {key, oneOf, shape, text, type Check, type Checked} from '../sealed.js';

export const appRoot = (): string => path.join(os.homedir(), 'Library', 'Application Support', 'Personal Assistant');
export const stateRoot = (): string => path.join(appRoot(), 'password-extension');
export const extensionFolder = (): string => path.join(stateRoot(), 'extension');

/** A private file's text; undefined only when there is no such file. */
export function readPrivate(file: string): string | undefined {
    let fd: number;
    try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
    try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600 || stat.size > 32_768) throw new Error('not a private file');
        return fs.readFileSync(fd, 'utf8');
    } finally { fs.closeSync(fd); }
}
/** Replaces the file in one step, so a reader sees the old text or the new. */
export function writePrivate(file: string, contents: string): void {
    fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700});
    const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${randomBytes(8).toString('hex')}`);
    try { fs.writeFileSync(temporary, contents, {mode: 0o600, flag: 'wx'}); fs.renameSync(temporary, file); }
    finally { fs.rmSync(temporary, {force: true}); }
}

/** Chrome's own rule for the ID of an extension whose manifest has this `key`. */
export const extensionId = (publicKey: string): string =>
    [...createHash('sha256').update(Buffer.from(publicKey, 'base64')).digest('hex').slice(0, 32)].map(c => String.fromCharCode(97 + parseInt(c, 16))).join('');

const orNull = <T>(check: Check<T>): Check<T | null> => (v): v is T | null => v === null || check(v);
/** `installationId` names the pairing; null until `pair` has compared both pins. */
const installation = shape({version: oneOf(1), connection, publicKey: text(1024), extensionId: text(32), installationId: orNull(key)});
export type Installation = Checked<typeof installation>;
const installationFile = () => path.join(stateRoot(), 'installation.json');
/** Undefined when nothing is installed; throws when the file cannot be read as one. */
export function readInstallation(): Installation | undefined {
    const contents = readPrivate(installationFile());
    if (contents === undefined) return undefined;
    const value: unknown = JSON.parse(contents);
    if (!installation(value) || value.extensionId !== extensionId(value.publicKey)) throw new Error('installation.json is not valid');
    return value;
}
export const writeInstallation = (value: Installation): void => writePrivate(installationFile(), JSON.stringify(value, null, 2) + '\n');
