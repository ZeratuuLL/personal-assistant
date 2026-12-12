import {randomBytes} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {defaultDebugDir, ensureDebugDir, runStamp} from '../../connector/debug-log.js';
import {HotelError} from '../../errors.js';
import {hiltonAccountErrorDisplay, sanitizeHiltonConfigurationSample, type HiltonAccountTrace, type HiltonConfigurationSample} from './account-errors.js';

/** Where the private file goes; tests point it at a `.dev` folder. */
export const hiltonDiagnosticSeams = {directory: (): string => defaultDebugDir()};

/** Whether a sample is the compatibility case this evidence is for: the page's own-data
 * configuration is there, but it fits no account profile or not the pricing profile. */
export const hiltonConfigurationIncompatible = (sample: HiltonConfigurationSample): boolean =>
    sample.present === 'true' && sample.ownData === 'true' && (!['auth', 'guests', 'search'].includes(sample.kind ?? '') || sample.profiles.pricing !== 'true');

/** Writes the latest Hilton configuration sample of a failed run to one new private file
 * (0600, never replacing or following an existing entry) in the existing debug directory, when
 * that sample is the compatibility case. It runs on every such failure, not only with --debug,
 * and is never shown to the user. Only the sample's closed fields, the failure code and a
 * closed-grammar step are written. It never throws and never changes the failure. Returns the
 * file, or nothing when nothing was written. */
export function writeHiltonConfigurationDiagnostic(trace: HiltonAccountTrace | undefined, failure: unknown): string | undefined {
    try {
        // Revalidated right before writing: whatever the trace holds, only valid declared fields are written.
        const sample = sanitizeHiltonConfigurationSample(trace?.configuration);
        if (!sample || !hiltonConfigurationIncompatible(sample)) return undefined;
        const dir = ensureDebugDir(hiltonDiagnosticSeams.directory());
        const stat = fs.lstatSync(dir);
        if (stat.isSymbolicLink() || !stat.isDirectory() || typeof process.getuid === 'function' && stat.uid !== process.getuid()) return undefined;
        const code = failure instanceof HotelError && /^[A-Z][A-Z0-9_]{1,63}$/.test(failure.code) ? failure.code : undefined;
        const step = failure instanceof HotelError && hiltonAccountErrorDisplay(failure.step).length ? failure.step : undefined;
        const record = {kind: 'hilton-configuration', ...code ? {code} : {}, ...step ? {step} : {}, sample};
        const file = path.join(dir, `hilton-${runStamp()}-${randomBytes(4).toString('hex')}-configuration.json`);
        const {O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW} = fs.constants;
        const fd = fs.openSync(file, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
        try { fs.writeSync(fd, JSON.stringify(record) + '\n'); } finally { fs.closeSync(fd); }
        return file;
    } catch { return undefined; }
}
