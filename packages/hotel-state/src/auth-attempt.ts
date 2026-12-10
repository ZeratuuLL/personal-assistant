import fs from 'node:fs';
import path from 'node:path';
import { privateRead } from '../../browser-extension/src/install.js';
import { exactKeys } from '../../browser-extension/src/protocol.js';
import { writePrivate, stateError, type StateErrorFactory } from './private-file.js';
// One shared, provider-neutral record of the last saved-password reservation for a
// target provider/profile. It names the exact credential ticket the signed worker may
// deliver; it is never an account record. Its timestamp is evidence only: it imposes no
// hold and grants or denies nothing. Writing it means an attempt may have happened.
export const authAttemptName = '.hotel-auth-attempt.json';
type AuthAttemptSource = 'hilton' | 'ihg' | 'marriott';
export type AuthAttempt = {
    version: 1;
    source: AuthAttemptSource;
    profile: string;
    attemptId: string;
    attemptedAt: number;
};
type AuthReservation =
    | { status: 'reserved'; attempt: AuthAttempt }
    | { status: 'changed'; attempt: AuthAttempt | undefined };
const sources: readonly AuthAttemptSource[] = ['hilton', 'ihg', 'marriott'];
const attemptIdPattern = /^[a-f0-9]{32}$/;
// Same profile names as bridge.ts: segments of a-z, 0-9, _ or -, joined by single dots, 1-32 characters.
const profilePattern = /^(?=.{1,32}$)[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/;
const timestamp = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;
const sameAttempt = (a: AuthAttempt | undefined, b: AuthAttempt | undefined) => a === b || !!a && !!b &&
    a.version === b.version && a.source === b.source && a.profile === b.profile && a.attemptId === b.attemptId && a.attemptedAt === b.attemptedAt;
// Codecs hold no state and acquire no locks. Callers hold the target provider
// profile lock around every read and reservation.
// Retired legacy suppression markers are never opened: they grant or deny nothing.
export function createAuthAttemptState(error: StateErrorFactory = stateError) {
    function invalid(): never { throw error('HOTEL_BROWSER_STATE_INVALID'); }
    function checkTarget(source: AuthAttemptSource, profile: string): void {
        if (!sources.includes(source) || !profilePattern.test(profile))
            throw error('INVALID_INPUT');
    }
    function present(file: string): boolean {
        try {
            return !!fs.lstatSync(file, { throwIfNoEntry: false });
        }
        catch {
            return invalid();
        }
    }
    function flush(file: string): void {
        try {
            const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
            try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
            const parent = fs.openSync(path.dirname(file), fs.constants.O_RDONLY);
            try { fs.fsyncSync(parent); } finally { fs.closeSync(parent); }
        }
        catch {
            invalid();
        }
    }
    function write(directory: string, attempt: AuthAttempt): AuthAttempt {
        const file = path.join(directory, authAttemptName);
        writePrivate(file, attempt, invalid, false, invalid);
        flush(file);
        return { ...attempt };
    }
    /** The common record only; never an import. A corrupt record is state-invalid, never absent. */
    function readAuthAttempt(directory: string, source: AuthAttemptSource, profile: string): AuthAttempt | undefined {
        checkTarget(source, profile);
        const file = path.join(directory, authAttemptName);
        if (!present(file))
            return undefined;
        let value: unknown;
        try {
            value = JSON.parse(privateRead(file, 4096));
        }
        catch {
            return invalid();
        }
        if (!exactKeys(value, ['version', 'source', 'profile', 'attemptId', 'attemptedAt']) || value.version !== 1 || value.source !== source || value.profile !== profile ||
            typeof value.attemptId !== 'string' || !attemptIdPattern.test(value.attemptId) || !timestamp(value.attemptedAt))
            return invalid();
        return value as unknown as AuthAttempt;
    }
    /** Durably reserve one saved-password dispatch before it happens. The caller passes the
     * exact record it previously observed; any change means another command won, and nothing
     * is written. No timestamp, old, recent or future, blocks a reservation. */
    function reserveAuthAttempt(directory: string, source: AuthAttemptSource, profile: string, expected: AuthAttempt | undefined, attemptId: string, options: { now?: number } = {}): AuthReservation {
        if (!attemptIdPattern.test(attemptId))
            throw error('INVALID_INPUT');
        const now = options.now ?? Date.now();
        const current = readAuthAttempt(directory, source, profile);
        if (!sameAttempt(current, expected))
            return { status: 'changed', attempt: current };
        if (!timestamp(now))
            invalid();
        return { status: 'reserved', attempt: write(directory, { version: 1, source, profile, attemptId, attemptedAt: now }) };
    }
    return { readAuthAttempt, reserveAuthAttempt };
}
export const authAttemptState = createAuthAttemptState(() => new Error('invalid hotel attempt state'));
