import { createHiltonState } from './hilton.js';
import fs from 'node:fs';
import path from 'node:path';
import { privateRead, type Connection } from '../../browser-extension/src/install.js';
import { exactKeys } from '../../browser-extension/src/protocol.js';
import { writePrivate, stateError, type StateErrorFactory } from './private-file.js';
const profilePattern = /^[a-z0-9_-]{1,32}$/;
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
// Configure error translation once at the caller boundary; codecs hold no state,
// acquire no locks, and perform no browser or recovery work.
export function createMarriottState(error: StateErrorFactory = stateError) {
    function invalid(): never { throw error('HOTEL_BROWSER_STATE_INVALID'); }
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
    // Route-only read for the profile-session policy. Any account binding file is
    // ignored, whether present, absent or obsolete.
    function readRouteState(directory: string, profile: string): { connection: Connection; route: MarriottPublicRoute } {
        const route = readMarriottPublicRoute(directory, profile);
        return { connection: createHiltonState(error).readHotelTransportConnection(path.join(path.dirname(path.dirname(directory)), 'hilton', route.transport.profile), route.transport.profile), route };
    }
    function writeMarriottRoute(directory: string, route: MarriottPublicRoute): void { writePrivate(path.join(directory, marriottPublicRouteName), route, invalid); }
    return { readMarriottPublicRoute, writeMarriottRoute, readRoute: readRouteState };
}
export const marriottState = createMarriottState(() => new Error('invalid Marriott worker state'));
