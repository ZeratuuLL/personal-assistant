import { createHiltonState } from './hilton.js';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { validProof, type AccountProof } from '../../browser-extension/src/account-protocol.js';
import { privateRead, type Connection } from '../../browser-extension/src/install.js';
import { exactKeys } from '../../browser-extension/src/protocol.js';
import { writePrivate, stateError, type StateErrorFactory } from './private-file.js';
const profilePattern = /^[a-z0-9_-]{1,32}$/;
export const marriottAccountBindingName = '.marriott-account-binding.json';
export const marriottRecoverySuppressionName = '.marriott-recovery-suppression.json';
export interface MarriottAccountTransport {
    source: 'hilton';
    profile: string;
    extensionId: string;
}
export interface MarriottAccountBinding extends AccountProof {
    version: 1;
    source: 'marriott';
    profile: string;
    transport: MarriottAccountTransport;
    establishedAt: number;
}
export interface MarriottRecoverySuppression {
    version: 1;
    source: 'marriott';
    profile: string;
    transport: MarriottAccountTransport;
    bindingFingerprint: string;
    reason: 'password-effect-unknown';
    createdAt: number;
}
export const marriottPublicRouteName = '.marriott-public-route.json';
export interface MarriottPublicRoute {
    version: 1;
    source: 'marriott';
    profile: string;
    transport: {
        source: 'hilton';
        profile: string;
    };
}
export interface MarriottState {
    connection: Connection;
    binding?: MarriottAccountBinding;
    route: MarriottPublicRoute;
}
interface BootstrapMarker {
    version: 1;
    source: 'marriott';
    profile: string;
    transport: MarriottPublicRoute['transport'];
    extensionId: string;
    salt: string;
    stateFingerprint: string;
    reason: 'password-effect-unknown';
    createdAt: number;
}
// These methods address bootstrap suppression; accountSuppressed reads the
// separate bound-account marker. Neither kind silently releases the other.
export interface MarriottStateAccess {
    read(directory: string, profile: string): MarriottState;
    suppressed(directory: string, state: MarriottState): boolean;
    suppress(directory: string, state: MarriottState, salt: string): void;
    clear(directory: string, state: MarriottState, salt: string): boolean;
    reauthorize(directory: string, state: MarriottState): boolean;
    clearVerified(directory: string, profile: string): boolean;
    accountSuppressed(directory: string, state: MarriottState): boolean;
    establish(directory: string, profile: string, state: MarriottState, proof: AccountProof): void;
}
// Configure error translation once at the caller boundary; codecs hold no state,
// acquire no locks, and perform no browser or recovery work.
export function createMarriottState(error: StateErrorFactory = stateError) {
    function invalid(): never { throw error('HOTEL_BROWSER_STATE_INVALID'); }
    function removeMarker(file: string): true {
        try {
            fs.unlinkSync(file);
            return true;
        }
        catch {
            invalid();
        }
    }
    function bindingFile(directory: string): string { return path.join(directory, marriottAccountBindingName); }
    function suppressionFile(directory: string): string { return path.join(directory, marriottRecoverySuppressionName); }
    function validTransportShape(value: unknown): value is MarriottAccountTransport {
        return exactKeys(value, ['source', 'profile', 'extensionId']) && value.source === 'hilton' && typeof value.profile === 'string' && /^[a-z0-9_-]{1,32}$/.test(value.profile) &&
            typeof value.extensionId === 'string' && /^[a-p]{32}$/.test(value.extensionId);
    }
    // Structural validity only. Freshness against the live route/connection is a
    // separate, ordered check so a stale transport profile is distinguishable
    // from a genuinely corrupted file.
    function validBindingShape(value: unknown, profile: string): value is MarriottAccountBinding {
        if (!exactKeys(value, ['version', 'source', 'profile', 'transport', 'salt', 'identityDigest', 'establishedAt']) || value.version !== 1 || value.source !== 'marriott' || value.profile !== profile)
            return false;
        if (!validTransportShape(value.transport) || !validProof({ salt: value.salt, identityDigest: value.identityDigest }))
            return false;
        return Number.isSafeInteger(value.establishedAt) && Number(value.establishedAt) > 0;
    }
    function readMarriottBinding(directory: string, profile: string): MarriottAccountBinding | undefined {
        const file = bindingFile(directory);
        if (!fs.lstatSync(file, { throwIfNoEntry: false }))
            return;
        let value: unknown;
        try {
            value = JSON.parse(privateRead(file, 4096));
        }
        catch {
            invalid();
        }
        if (!validBindingShape(value, profile))
            invalid();
        return value;
    }
    // Write-once: an already-attached account is never silently replaced or
    // rebound. Callers hold the agreed marriott/hilton dual lock; this function
    // acquires none and trusts an already-prepared, already-locked directory.
    function establishMarriottAccountBinding(directory: string, profile: string, proof: AccountProof, route: MarriottPublicRoute, connection: Connection, conflict: () => never = () => { throw error('PROFILE_ALREADY_EXISTS'); }): MarriottAccountBinding {
        if (!profilePattern.test(profile))
            throw error('INVALID_INPUT');
        if (!validProof(proof))
            invalid();
        const file = bindingFile(directory);
        if (fs.lstatSync(file, { throwIfNoEntry: false }))
            conflict();
        const binding: MarriottAccountBinding = { version: 1, source: 'marriott', profile, transport: { source: 'hilton', profile: route.transport.profile, extensionId: connection.extensionId }, salt: proof.salt, identityDigest: proof.identityDigest, establishedAt: Date.now() };
        writePrivate(file, binding, conflict, true, conflict);
        return binding;
    }
    function suppressionFingerprint(binding: MarriottAccountBinding): string {
        return createHash('sha256').update([
            binding.source, binding.profile, binding.transport.source, binding.transport.profile,
            binding.transport.extensionId, binding.salt, binding.identityDigest,
        ].join('\0')).digest('hex');
    }
    function validSuppression(value: unknown, binding: MarriottAccountBinding): value is MarriottRecoverySuppression {
        if (!exactKeys(value, ['version', 'source', 'profile', 'transport', 'bindingFingerprint', 'reason', 'createdAt']))
            return false;
        return value.version === 1 && value.source === 'marriott' && value.profile === binding.profile &&
            exactKeys(value.transport, ['source', 'profile', 'extensionId']) && value.transport.source === binding.transport.source && value.transport.profile === binding.transport.profile && value.transport.extensionId === binding.transport.extensionId &&
            value.bindingFingerprint === suppressionFingerprint(binding) && value.reason === 'password-effect-unknown' && Number.isSafeInteger(value.createdAt) && Number(value.createdAt) > 0;
    }
    function hasMarriottRecoverySuppression(directory: string, profile: string): boolean {
        if (!profilePattern.test(profile))
            throw error('INVALID_INPUT');
        return !!fs.lstatSync(suppressionFile(directory), { throwIfNoEntry: false });
    }
    function marriottRecoverySuppressed(directory: string, profile: string, binding: MarriottAccountBinding): boolean {
        if (!profilePattern.test(profile))
            throw error('INVALID_INPUT');
        if (binding.profile !== profile)
            invalid();
        const file = suppressionFile(directory), entry = fs.lstatSync(file, { throwIfNoEntry: false });
        if (!entry)
            return false;
        let value: unknown;
        try {
            value = JSON.parse(privateRead(file, 4096));
        }
        catch {
            invalid();
        }
        if (!validSuppression(value, binding))
            invalid();
        return true;
    }
    function suppressMarriottRecovery(directory: string, profile: string, binding: MarriottAccountBinding): void {
        if (!profilePattern.test(profile))
            throw error('INVALID_INPUT');
        if (binding.profile !== profile)
            invalid();
        const value: MarriottRecoverySuppression = { version: 1, source: 'marriott', profile: binding.profile, transport: binding.transport, bindingFingerprint: suppressionFingerprint(binding), reason: 'password-effect-unknown', createdAt: Date.now() };
        writePrivate(suppressionFile(directory), value, invalid, false, invalid);
    }
    function clearMarriottRecoverySuppression(directory: string, profile: string, binding: MarriottAccountBinding): boolean {
        if (!profilePattern.test(profile))
            throw error('INVALID_INPUT');
        if (binding.profile !== profile)
            invalid();
        const file = suppressionFile(directory);
        if (!fs.lstatSync(file, { throwIfNoEntry: false }))
            return false;
        if (!marriottRecoverySuppressed(directory, profile, binding))
            return false;
        return removeMarker(file);
    }
    function readMarriottPublicRoute(directory: string, profile: string): MarriottPublicRoute {
        if (!profilePattern.test(profile))
            throw error('INVALID_INPUT');
        const file = path.join(directory, marriottPublicRouteName);
        if (!fs.lstatSync(file, { throwIfNoEntry: false }))
            throw error('MARRIOTT_PUBLIC_ROUTE_REQUIRED');
        let v: unknown;
        try {
            v = JSON.parse(privateRead(file, 4096));
        }
        catch {
            invalid();
        }
        if (!exactKeys(v, ['version', 'source', 'profile', 'transport']) || v.version !== 1 || v.source !== 'marriott' || v.profile !== profile || !exactKeys(v.transport, ['source', 'profile']) || v.transport.source !== 'hilton' || typeof v.transport.profile !== 'string')
            invalid();
        if (!profilePattern.test(v.transport.profile))
            throw error('INVALID_INPUT');
        return v as unknown as MarriottPublicRoute;
    }
    const bootstrapSuppressionFile = (directory: string) => path.join(directory, '.marriott-bootstrap-suppression.json');
    const accountSuppressionFile = suppressionFile;
    const fingerprint = (state: MarriottState, salt: string) => createHash('sha256').update([state.route.source, state.route.profile, state.route.transport.source, state.route.transport.profile, state.connection.extensionId, salt, state.binding?.salt ?? '', state.binding?.identityDigest ?? ''].join('\0')).digest('hex');
    function readState(directory: string, profile: string): MarriottState {
        const route = readMarriottPublicRoute(directory, profile);
        const connection = createHiltonState(error).readHotelTransportConnection(path.join(path.dirname(path.dirname(directory)), 'hilton', route.transport.profile), route.transport.profile), binding = readMarriottBinding(directory, profile);
        if (binding && (binding.transport.profile !== route.transport.profile || binding.transport.extensionId !== connection.extensionId))
            invalid();
        return binding ? { connection, route, binding } : { connection, route };
    }
    // Route-only read for the profile-session policy. Any account binding file is
    // ignored, whether present, absent or obsolete.
    function readRouteState(directory: string, profile: string): { connection: Connection; route: MarriottPublicRoute } {
        const route = readMarriottPublicRoute(directory, profile);
        return { connection: createHiltonState(error).readHotelTransportConnection(path.join(path.dirname(path.dirname(directory)), 'hilton', route.transport.profile), route.transport.profile), route };
    }
    function writeMarriottRoute(directory: string, route: MarriottPublicRoute): void { writePrivate(path.join(directory, marriottPublicRouteName), route, invalid); }
    function readBootstrapMarker(directory: string, state: MarriottState): BootstrapMarker | undefined {
        const file = bootstrapSuppressionFile(directory);
        if (!fs.lstatSync(file, { throwIfNoEntry: false }))
            return undefined;
        let value: unknown;
        try {
            value = JSON.parse(privateRead(file, 4096));
        }
        catch {
            return invalid();
        }
        const record = value as Record<string, unknown>;
        if (!exactKeys(value, ['version', 'source', 'profile', 'transport', 'extensionId', 'salt', 'stateFingerprint', 'reason', 'createdAt']) || record.version !== 1 || record.source !== 'marriott' || record.profile !== state.route.profile || !exactKeys(record.transport, ['source', 'profile']) || record.transport.source !== 'hilton' || record.transport.profile !== state.route.transport.profile || record.extensionId !== state.connection.extensionId || typeof record.salt !== 'string' || !/^[a-f0-9]{64}$/.test(record.salt) || record.reason !== 'password-effect-unknown' || !Number.isSafeInteger(record.createdAt) || Number(record.createdAt) <= 0)
            invalid();
        const current = fingerprint(state, record.salt as string), bootstrap = state.binding ? fingerprint({ ...state, binding: undefined }, record.salt as string) : current;
        if (record.stateFingerprint !== current && record.stateFingerprint !== bootstrap)
            invalid();
        return record as unknown as BootstrapMarker;
    }
    function suppressed(directory: string, state: MarriottState): boolean {
        return readBootstrapMarker(directory, state) !== undefined;
    }
    function accountSuppressed(directory: string, state: MarriottState): boolean {
        if (!fs.lstatSync(accountSuppressionFile(directory), { throwIfNoEntry: false }))
            return false;
        if (!state.binding)
            invalid();
        return marriottRecoverySuppressed(directory, state.route.profile, state.binding);
    }
    function suppress(directory: string, state: MarriottState, salt: string): void {
        if (!/^[a-f0-9]{64}$/.test(salt))
            invalid();
        const value = { version: 1, source: 'marriott', profile: state.route.profile, transport: state.route.transport, extensionId: state.connection.extensionId, salt, stateFingerprint: fingerprint(state, salt), reason: 'password-effect-unknown', createdAt: Date.now() };
        writePrivate(bootstrapSuppressionFile(directory), value, invalid);
    }
    function clear(directory: string, state: MarriottState, salt: string): boolean {
        const current = readState(directory, state.route.profile), base = { connection: current.connection, route: current.route };
        if (JSON.stringify(base) !== JSON.stringify({ connection: state.connection, route: state.route }))
            invalid();
        const markerState = state.binding ? current : { ...current, binding: undefined };
        if (state.binding) {
            if (JSON.stringify(current) !== JSON.stringify(state) || salt !== state.binding.salt)
                invalid();
        }
        else if (current.binding && (current.binding.salt !== salt || current.binding.transport.extensionId !== state.connection.extensionId))
            invalid();
        const file = bootstrapSuppressionFile(directory);
        if (!fs.lstatSync(file, { throwIfNoEntry: false }))
            return false;
        const marker = readBootstrapMarker(directory, markerState);
        if (!marker)
            return false;
        if (marker.salt !== salt)
            invalid();
        return removeMarker(file);
    }
    function clearVerified(directory: string, profile: string): boolean {
        const current = readState(directory, profile);
        if (!current.binding)
            return false;
        const file = bootstrapSuppressionFile(directory);
        if (!fs.lstatSync(file, { throwIfNoEntry: false }))
            return false;
        if (!readBootstrapMarker(directory, current))
            invalid();
        return removeMarker(file);
    }
    function reauthorize(directory: string, state: MarriottState): boolean {
        const current = readState(directory, state.route.profile);
        if (JSON.stringify(current) !== JSON.stringify(state))
            invalid();
        const file = bootstrapSuppressionFile(directory);
        if (!fs.lstatSync(file, { throwIfNoEntry: false }))
            return false;
        if (!readBootstrapMarker(directory, current))
            invalid();
        return removeMarker(file);
    }
    function establish(directory: string, profile: string, state: MarriottState, proof: AccountProof): void {
        if (state.binding || !validProof(proof) || proof.salt.length !== 64)
            invalid();
        const current = readState(directory, profile);
        if (JSON.stringify(current) !== JSON.stringify(state) || current.binding)
            invalid();
        establishMarriottAccountBinding(directory, profile, proof, state.route, state.connection, invalid);
    }
    return { readMarriottPublicRoute, readMarriottBinding, establishMarriottAccountBinding, hasMarriottRecoverySuppression, marriottRecoverySuppressed, suppressMarriottRecovery, clearMarriottRecoverySuppression, writeMarriottRoute, read: readState, readRoute: readRouteState, suppressed, suppress, clear, reauthorize, clearVerified, accountSuppressed, establish };
}
export const marriottState = createMarriottState(() => new Error('invalid Marriott worker state'));
