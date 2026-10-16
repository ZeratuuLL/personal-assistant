import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { privateRead } from '../../browser-extension/src/install.js';
import { exactKeys } from '../../browser-extension/src/protocol.js';
import { writePrivate, stateError, type StateErrorFactory } from './private-file.js';
// One shared, provider-neutral record of the last saved-password attempt for a
// target provider/profile. It is a rate-limit fact, never an account record or
// a login blocker. Writing it means an attempt may have happened.
export const authAttemptName = '.hotel-auth-attempt.json';
/** Initial automatic-attempt interval: a design default, not a provider limit. */
export const automaticAttemptIntervalMs = 6 * 60 * 60 * 1000;
export type AuthAttemptSource = 'hilton' | 'ihg' | 'marriott';
export type AuthAttempt = {
    version: 1;
    source: AuthAttemptSource;
    profile: string;
    attemptId: string;
    attemptedAt: number;
};
export type AuthReservation =
    | { status: 'reserved'; attempt: AuthAttempt }
    | { status: 'interval-closed'; attempt: AuthAttempt }
    | { status: 'changed'; attempt: AuthAttempt | undefined };
const attemptIdPattern = /^[a-f0-9]{32}$/;
const profilePattern = /^[a-z0-9_-]{1,32}$/;
const timestamp = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;
const sameAttempt = (a: AuthAttempt | undefined, b: AuthAttempt | undefined) => a === b || !!a && !!b &&
    a.version === b.version && a.source === b.source && a.profile === b.profile && a.attemptId === b.attemptId && a.attemptedAt === b.attemptedAt;
/** Automatic eligibility only. A future timestamp keeps the interval closed and
 * a clock moving backward never opens it. Explicit login does not consult this. */
export function automaticAttemptOpen(attempt: AuthAttempt | undefined, now: number): boolean {
    return !attempt || now >= attempt.attemptedAt + automaticAttemptIntervalMs;
}
// Legacy suppression markers that may carry attempt history. A known format is
// an exact (version, key set, reason) combination; any other safely readable
// content, including an unknown version, counts as an attempt at migration time.
type LegacyFormat = { version: number; keys: string[] };
const hiltonV1Keys = ['version', 'source', 'profile', 'extensionId', 'bindingFingerprint', 'reason', 'createdAt'];
const legacyMarkers: Record<AuthAttemptSource, { file: string[]; formats: LegacyFormat[] }[]> = {
    hilton: [{ file: ['.hotel-browser-bridge', 'recovery-suppression.json'], formats: [
        { version: 1, keys: hiltonV1Keys },
        { version: 2, keys: [...hiltonV1Keys, 'attemptId'] },
    ] }],
    ihg: [{ file: ['.ihg-recovery-suppression.json'], formats: [
        { version: 1, keys: ['version', 'source', 'profile', 'connectionDigest', 'installationId', 'bindingFingerprint', 'reason', 'createdAt'] },
    ] }],
    marriott: [
        { file: ['.marriott-recovery-suppression.json'], formats: [
            { version: 1, keys: ['version', 'source', 'profile', 'transport', 'bindingFingerprint', 'reason', 'createdAt'] },
        ] },
        { file: ['.marriott-bootstrap-suppression.json'], formats: [
            { version: 1, keys: ['version', 'source', 'profile', 'transport', 'extensionId', 'salt', 'stateFingerprint', 'reason', 'createdAt'] },
        ] },
    ],
};
// Codecs hold no state and acquire no locks. Callers hold the existing
// target-then-transport profile locks around every read, import and reservation.
export function createAuthAttemptState(error: StateErrorFactory = stateError) {
    function invalid(): never { throw error('HOTEL_BROWSER_STATE_INVALID'); }
    function checkTarget(source: AuthAttemptSource, profile: string): void {
        if (!Object.hasOwn(legacyMarkers, source) || !profilePattern.test(profile))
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
    /** The new record only. A corrupt record is state-invalid, never absent. */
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
    // Maximum legacy timestamp for this provider/profile, or undefined when no
    // marker exists. Unsafe or unreadable files fail without being touched.
    function legacyAttemptTime(directory: string, source: AuthAttemptSource, profile: string, now: number): number | undefined {
        let latest: number | undefined;
        for (const marker of legacyMarkers[source]) {
            const file = path.join(directory, ...marker.file);
            if (!present(file))
                continue;
            let text: string;
            try {
                text = privateRead(file, 4096);
            }
            catch {
                return invalid();
            }
            let value: unknown;
            try {
                value = JSON.parse(text);
            }
            catch {
                value = undefined;
            }
            const record = value as Record<string, unknown> | undefined;
            const known = marker.formats.some(format => exactKeys(value, format.keys) && record!.version === format.version) && record!.reason === 'password-effect-unknown' && record!.source === source && record!.profile === profile && timestamp(record!.createdAt);
            const time = known ? Number(record!.createdAt) : now;
            latest = latest === undefined ? time : Math.max(latest, time);
        }
        return latest;
    }
    /** First-read state: the new record when present (authoritative), otherwise a
     * one-time import of legacy marker history. Legacy files are never modified.
     * With no legacy marker, nothing is written and no cooldown is created. */
    function loadAuthAttempt(directory: string, source: AuthAttemptSource, profile: string, now = Date.now()): AuthAttempt | undefined {
        const current = readAuthAttempt(directory, source, profile);
        if (current)
            return current;
        const attemptedAt = legacyAttemptTime(directory, source, profile, now);
        if (attemptedAt === undefined)
            return undefined;
        return write(directory, { version: 1, source, profile, attemptId: randomBytes(16).toString('hex'), attemptedAt });
    }
    /** Durably reserve one attempt before any credential dispatch. The caller passes
     * the exact record it previously observed; any change means another command
     * won, and nothing is written. Only explicit login bypasses the interval. */
    function reserveAuthAttempt(directory: string, source: AuthAttemptSource, profile: string, expected: AuthAttempt | undefined, attemptId: string, options: { explicitLogin: boolean; now?: number }): AuthReservation {
        if (!attemptIdPattern.test(attemptId))
            throw error('INVALID_INPUT');
        const now = options.now ?? Date.now();
        const current = loadAuthAttempt(directory, source, profile, now);
        if (!sameAttempt(current, expected))
            return { status: 'changed', attempt: current };
        if (!options.explicitLogin && !automaticAttemptOpen(current, now))
            return { status: 'interval-closed', attempt: current! };
        if (!timestamp(now))
            invalid();
        return { status: 'reserved', attempt: write(directory, { version: 1, source, profile, attemptId, attemptedAt: now }) };
    }
    return { readAuthAttempt, loadAuthAttempt, reserveAuthAttempt };
}
export const authAttemptState = createAuthAttemptState(() => new Error('invalid hotel attempt state'));
