import { createHiltonState } from './hilton.js';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { privateRead, type Connection } from '../../browser-extension/src/install.js';
import { exactKeys } from '../../browser-extension/src/protocol.js';
import { validProof, type AccountProof } from '../../browser-extension/src/account-protocol.js';
import { writePrivate, stateError, type StateErrorFactory } from './private-file.js';
const profilePattern = /^[a-z0-9_-]{1,32}$/;
export const ihgOrdinaryRouteName = '.ihg-ordinary-route.json', ihgOrdinaryAccountName = '.ihg-ordinary-account.json';
export const ihgRecoverySuppressionName = '.ihg-recovery-suppression.json';
export interface IhgRoute {
    version: 1;
    source: 'ihg';
    profile: string;
    transport: {
        source: 'hilton';
        profile: string;
    };
    connectionDigest: string;
}
export interface IhgBinding extends AccountProof {
    version: 1;
    source: 'ihg';
    profile: string;
    connectionDigest: string;
    installationId: string;
    establishedAt: number;
}
interface IhgRecoverySuppression {
    version: 1;
    source: 'ihg';
    profile: string;
    connectionDigest: string;
    installationId: string;
    bindingFingerprint: string;
    reason: 'password-effect-unknown';
    createdAt: number;
}
// Configure error translation once at the caller boundary; codecs hold no state,
// acquire no locks, and perform no browser or recovery work.
export function createIhgState(error: StateErrorFactory = stateError) {
    const hex = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
    function invalid(): never { throw error('HOTEL_BROWSER_STATE_INVALID'); }
    const fingerprint = (connection: Connection) => createHash('sha256').update(JSON.stringify([connection.extensionId, connection.port, connection.token])).digest('hex');
    function readIhgOrdinaryRoute(directory: string, profile: string): IhgRoute {
        if (!profilePattern.test(profile))
            throw error('INVALID_INPUT');
        const file = path.join(directory, ihgOrdinaryRouteName);
        if (!fs.lstatSync(file, { throwIfNoEntry: false }))
            throw error('IHG_ORDINARY_ROUTE_REQUIRED');
        let value: unknown;
        try {
            value = JSON.parse(privateRead(file, 4096));
        }
        catch {
            return invalid();
        }
        if (!exactKeys(value, ['version', 'source', 'profile', 'transport', 'connectionDigest']) || value.version !== 1 || value.source !== 'ihg' || value.profile !== profile || !hex(value.connectionDigest) || !exactKeys(value.transport, ['source', 'profile']) || value.transport.source !== 'hilton' || typeof value.transport.profile !== 'string')
            return invalid();
        if (!profilePattern.test(value.transport.profile))
            throw error('INVALID_INPUT');
        return value as unknown as IhgRoute;
    }
    function readIhgBinding(directory: string, profile: string): IhgBinding | undefined {
        const file = path.join(directory, ihgOrdinaryAccountName);
        if (!fs.lstatSync(file, { throwIfNoEntry: false }))
            return;
        try {
            const value: unknown = JSON.parse(privateRead(file, 4096));
            if (!exactKeys(value, ['version', 'source', 'profile', 'connectionDigest', 'installationId', 'establishedAt', 'salt', 'identityDigest']) || value.version !== 1 || value.source !== 'ihg' || value.profile !== profile || !hex(value.connectionDigest) || !hex(value.installationId) || !Number.isSafeInteger(value.establishedAt) || Number(value.establishedAt) <= 0 || !validProof({ salt: value.salt, identityDigest: value.identityDigest }))
                return invalid();
            return value as unknown as IhgBinding;
        }
        catch {
            return invalid();
        }
    }
    const bindingFingerprint = (binding: IhgBinding) => createHash('sha256').update(binding.salt + '\0' + binding.identityDigest).digest('hex');
    function suppressionFile(directory: string): string { return path.join(directory, ihgRecoverySuppressionName); }
    function hasIhgRecoverySuppression(directory: string): boolean { return !!fs.lstatSync(suppressionFile(directory), { throwIfNoEntry: false }); }
    function ihgRecoverySuppressed(directory: string, binding: IhgBinding): boolean {
        const file = suppressionFile(directory);
        if (!fs.lstatSync(file, { throwIfNoEntry: false }))
            return false;
        try {
            const value: unknown = JSON.parse(privateRead(file, 4096));
            if (!exactKeys(value, ['version', 'source', 'profile', 'connectionDigest', 'installationId', 'bindingFingerprint', 'reason', 'createdAt']) || value.version !== 1 || value.source !== 'ihg' || value.profile !== binding.profile || value.connectionDigest !== binding.connectionDigest || value.installationId !== binding.installationId || value.bindingFingerprint !== bindingFingerprint(binding) || value.reason !== 'password-effect-unknown' || !Number.isSafeInteger(value.createdAt) || Number(value.createdAt) <= 0)
                invalid();
            return true;
        }
        catch {
            return invalid();
        }
    }
    function suppressIhgRecovery(directory: string, binding: IhgBinding): void {
        const value: IhgRecoverySuppression = { version: 1, source: 'ihg', profile: binding.profile, connectionDigest: binding.connectionDigest, installationId: binding.installationId, bindingFingerprint: bindingFingerprint(binding), reason: 'password-effect-unknown', createdAt: Date.now() };
        writePrivate(suppressionFile(directory), value, invalid);
    }
    function clearIhgRecoverySuppression(directory: string, binding: IhgBinding): boolean {
        const file = suppressionFile(directory);
        if (!fs.lstatSync(file, { throwIfNoEntry: false }))
            return false;
        if (!ihgRecoverySuppressed(directory, binding))
            return false;
        try {
            fs.unlinkSync(file);
            return true;
        }
        catch {
            return invalid();
        }
    }
    function writeIhgRoute(directory: string, route: IhgRoute): void { writePrivate(path.join(directory, ihgOrdinaryRouteName), route, invalid); }
    function writeIhgBinding(directory: string, binding: IhgBinding): void { writePrivate(path.join(directory, ihgOrdinaryAccountName), binding, invalid); }
    // Worker read contract requires a bound account and current (v2) explicit Hilton
    // transport. The harness chooses its transport path and maps missing/stale state.
    function readIhgState(directory: string, profile: string) {
        const route = readIhgOrdinaryRoute(directory, profile), binding = readIhgBinding(directory, profile);
        if (!binding || binding.connectionDigest !== route.connectionDigest)
            invalid();
        const connection = createHiltonState(error).readHotelTransportConnection(path.join(path.dirname(path.dirname(directory)), 'hilton', route.transport.profile), route.transport.profile);
        if (fingerprint(connection) !== route.connectionDigest)
            invalid();
        return { connection, binding, route };
    }
    // Route-only read for the profile-session policy: the explicit Hilton transport
    // must still match the route's connection digest; no account binding is read.
    function readIhgRouteState(directory: string, profile: string) {
        const route = readIhgOrdinaryRoute(directory, profile);
        const connection = createHiltonState(error).readHotelTransportConnection(path.join(path.dirname(path.dirname(directory)), 'hilton', route.transport.profile), route.transport.profile);
        if (fingerprint(connection) !== route.connectionDigest)
            invalid();
        return { connection, route };
    }
    function clearIhgVerifiedRecoverySuppression(directory: string, binding: IhgBinding): boolean {
        const current = readIhgState(directory, binding.profile).binding;
        if (current.version !== binding.version || current.source !== binding.source || current.profile !== binding.profile || current.connectionDigest !== binding.connectionDigest || current.installationId !== binding.installationId || current.establishedAt !== binding.establishedAt || current.salt !== binding.salt || current.identityDigest !== binding.identityDigest)
            invalid();
        return clearIhgRecoverySuppression(directory, current);
    }
    return { readIhgOrdinaryRoute, readIhgBinding, hasIhgRecoverySuppression, ihgRecoverySuppressed, suppressIhgRecovery, clearIhgRecoverySuppression, readIhgState, readIhgRouteState, clearIhgVerifiedRecoverySuppression, writeIhgRoute, writeIhgBinding, fingerprint };
}
export const ihgState = createIhgState(() => new Error('invalid IHG worker state'));
