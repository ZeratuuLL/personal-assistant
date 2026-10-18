import { createHiltonState } from './hilton.js';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { privateRead, type Connection } from '../../browser-extension/src/install.js';
import { exactKeys } from '../../browser-extension/src/protocol.js';
import { writePrivate, stateError, type StateErrorFactory } from './private-file.js';
const profilePattern = /^[a-z0-9_-]{1,32}$/;
export const ihgOrdinaryRouteName = '.ihg-ordinary-route.json';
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
    function writeIhgRoute(directory: string, route: IhgRoute): void { writePrivate(path.join(directory, ihgOrdinaryRouteName), route, invalid); }
    // Route-only read for the profile-session policy: the explicit Hilton transport
    // must still match the route's connection digest; no account binding is read.
    function readIhgRouteState(directory: string, profile: string) {
        const route = readIhgOrdinaryRoute(directory, profile);
        const connection = createHiltonState(error).readHotelTransportConnection(path.join(path.dirname(path.dirname(directory)), 'hilton', route.transport.profile), route.transport.profile);
        if (fingerprint(connection) !== route.connectionDigest)
            invalid();
        return { connection, route };
    }
    return { readIhgOrdinaryRoute, readIhgRouteState, writeIhgRoute, fingerprint };
}
export const ihgState = createIhgState(() => new Error('invalid IHG worker state'));
