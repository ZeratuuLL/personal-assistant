import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {privateRead, readDeviceConnection, type Connection} from '../../../browser-extension/src/install.js';
import {validProof, type AccountProof} from '../../../browser-extension/src/account-protocol.js';
import {createHiltonState, type HotelBrowserBinding} from '../../../hotel-state/src/hilton.js';
import {createIhgState, ihgRecoverySuppressionName, type IhgBinding, type IhgRoute} from '../../../hotel-state/src/ihg.js';
import {createMarriottState, marriottRecoverySuppressionName, type MarriottAccountBinding, type MarriottPublicRoute} from '../../../hotel-state/src/marriott.js';
import {HotelError} from '../errors.js';
import {Sessions, validate} from '../session.js';
import type {HotelSource} from '../sources.js';
import {immutableAccountSnapshot} from '../verified-account-work.js';
import {connectorSidecarName} from './client-discovery.js';

const error = (code: ConstructorParameters<typeof HotelError>[0]) => new HotelError(code);
const hilton = createHiltonState(error), ihg = createIhgState(error), marriott = createMarriottState(error);
type Binding = HotelBrowserBinding | IhgBinding | MarriottAccountBinding;
type Route = IhgRoute | MarriottPublicRoute;
/** Private, in-memory continuity snapshot. Never serialize this into a result or
 * checkout: connection includes the unchanged device token. */
export interface LocalStateSnapshot {
    source: HotelSource;
    profile: string;
    transportProfile: string;
    connectionRoot: string;
    connection: Connection;
    route?: Route;
    binding?: Binding;
    discovery?: string;
    markers: Readonly<Record<string, string>>;
}

// Check before Sessions.ensure can create a profile or lock directory. Resolve
// ancestors too, so a symlink to a checkout cannot disguise private state.
export function assertExternalHotelState(root: string): void {
    if (!path.isAbsolute(root) || path.resolve(root) !== root) throw new HotelError('PROFILE_MISMATCH');
    let ancestor = root;
    while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor);
    for (let current = fs.realpathSync(ancestor);;) {
        if (current !== fs.realpathSync(os.homedir()) && fs.existsSync(path.join(current, '.git'))) throw new HotelError('PROFILE_MISMATCH');
        const parent = path.dirname(current);
        if (parent === current) break;
        current = parent;
    }
}

/** All callbacks inside transactions are synchronous, local codec operations.
 * No browser admission, accessor, human callback or provider engine runs here. */
export class LocalHotelState {
    constructor(readonly source: HotelSource, readonly profile: string, private readonly sessions = new Sessions()) {
        validate(source, profile);
        assertExternalHotelState(sessions.root);
    }
    private transaction<T>(work: (directory: string, current: LocalStateSnapshot) => T): Promise<T> {
        assertExternalHotelState(this.sessions.root);
        return this.sessions.locked(this.source, this.profile, async directory => {
            const route = this.source === 'ihg' ? ihg.readIhgOrdinaryRoute(directory, this.profile) :
                this.source === 'marriott' ? marriott.readMarriottPublicRoute(directory, this.profile) : undefined;
            const transportProfile = route?.transport.profile ?? this.profile;
            const read = () => work(directory, this.read(directory, transportProfile, route));
            // Hilton's target IS its transport. Never acquire the same lock twice.
            return this.source === 'hilton' ? read() : this.sessions.locked('hilton', transportProfile, async () => read());
        });
    }
    private read(directory: string, transportProfile: string, route?: Route): LocalStateSnapshot {
        const transportDirectory = this.sessions.directory('hilton', transportProfile);
        const connectionRoot = hilton.hotelConnectionRoot(transportDirectory);
        let connection: Connection, binding: Binding | undefined, files: string[];
        if (this.source === 'hilton') {
            hilton.readHotelBrowserSettings(directory, 'hilton', this.profile);
            connection = readDeviceConnection(connectionRoot);
            binding = hilton.readHotelBrowserBinding(directory, 'hilton', this.profile, connection);
            if (hilton.hasHiltonRecoverySuppression(directory)) {
                if (!binding) throw new HotelError('HOTEL_BROWSER_STATE_INVALID');
                hilton.hiltonRecoverySuppressed(directory, binding);
            }
            files = [path.join(connectionRoot, 'recovery-suppression.json')];
        } else if (this.source === 'ihg') {
            const currentRoute = ihg.readIhgOrdinaryRoute(directory, this.profile);
            if (!isDeepStrictEqual(route, currentRoute)) throw new HotelError('PROFILE_MISMATCH');
            connection = hilton.readHotelTransportConnection(transportDirectory, transportProfile);
            if (ihg.fingerprint(connection) !== currentRoute.connectionDigest) throw new HotelError('PROFILE_MISMATCH');
            binding = ihg.readIhgBinding(directory, this.profile);
            if (binding && binding.connectionDigest !== currentRoute.connectionDigest) throw new HotelError('PROFILE_MISMATCH');
            if (ihg.hasIhgRecoverySuppression(directory)) {
                if (!binding) throw new HotelError('HOTEL_BROWSER_STATE_INVALID');
                ihg.ihgRecoverySuppressed(directory, binding);
            }
            files = [path.join(directory, ihgRecoverySuppressionName)];
        } else {
            const current = marriott.read(directory, this.profile);
            if (!isDeepStrictEqual(route, current.route)) throw new HotelError('PROFILE_MISMATCH');
            ({connection, binding} = current);
            marriott.suppressed(directory, current);
            marriott.accountSuppressed(directory, current);
            files = [path.join(directory, marriottRecoverySuppressionName), path.join(directory, '.marriott-bootstrap-suppression.json')];
        }
        // Preserve exact marker bytes, not just a boolean. A changed or replaced
        // marker during an unlocked interval cannot be erased by old evidence.
        const markers = Object.fromEntries(files.filter(file => fs.lstatSync(file, {throwIfNoEntry: false})).map(file => [file, privateRead(file, 4096)]));
        const discoveryFile = path.join(connectionRoot, connectorSidecarName);
        const discovery = fs.lstatSync(discoveryFile, {throwIfNoEntry: false}) ? privateRead(discoveryFile, 32768) : undefined;
        return immutableAccountSnapshot({source: this.source, profile: this.profile, transportProfile, connectionRoot, connection, route, binding, markers, discovery});
    }
    snapshot(): Promise<LocalStateSnapshot> { return this.transaction((_directory, current) => current); }
    async revalidate(expected: LocalStateSnapshot): Promise<void> {
        await this.transaction((_directory, current) => this.same(current, expected));
    }
    private same(current: LocalStateSnapshot, expected: LocalStateSnapshot): void {
        if (!isDeepStrictEqual(current, expected)) throw new HotelError('PROFILE_MISMATCH');
    }
    async arm(expected: LocalStateSnapshot, salt: string): Promise<LocalStateSnapshot> {
        return this.transaction((directory, current) => {
            this.same(current, expected);
            if (Object.keys(current.markers).length) throw new HotelError('CREDENTIAL_RECOVERY_SUPPRESSED');
            if (this.source === 'hilton' && current.binding) hilton.suppressHiltonRecovery(directory, current.binding as HotelBrowserBinding);
            else if (this.source === 'ihg' && current.binding) ihg.suppressIhgRecovery(directory, current.binding as IhgBinding);
            else if (this.source === 'marriott') {
                if (current.binding) marriott.suppressMarriottRecovery(directory, this.profile, current.binding as MarriottAccountBinding);
                else marriott.suppress(directory, marriott.read(directory, this.profile), salt);
            } else throw new HotelError('HOTEL_ACCOUNT_CONNECT_REQUIRED');
            // Flush the existing format before dispatch. No parallel-format marker.
            const next = this.read(directory, current.transportProfile, current.route);
            for (const file of Object.keys(next.markers)) {
                const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
                try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
                const parent = fs.openSync(path.dirname(file), fs.constants.O_RDONLY);
                try { fs.fsyncSync(parent); } finally { fs.closeSync(parent); }
            }
            return next;
        });
    }
    /** Called only by recovery policy after fresh proof, required consent and
     * confirmed account-resource cleanup. There is no reauthorize/reset API. */
    async verified(expected: LocalStateSnapshot, proof: AccountProof, installationId: string, confirmedNewBinding: boolean, check: () => void): Promise<LocalStateSnapshot> {
        return this.transaction((directory, current) => {
            this.same(current, expected);
            check();
            if (!validProof(proof)) throw new HotelError('UNEXPECTED_RESPONSE');
            if (this.source === 'ihg' && !/^[a-f0-9]{64}$/.test(installationId)) throw new HotelError('PROFILE_MISMATCH');
            // Ruling 6: an IHG binding is bound to the one installation value. A
            // mismatch fails closed before any rebinding or suppression clearing.
            if (this.source === 'ihg' && current.binding && (current.binding as IhgBinding).installationId !== installationId) throw new HotelError('PROFILE_MISMATCH');
            if (current.binding) {
                if (proof.salt !== current.binding.salt || proof.identityDigest !== current.binding.identityDigest) throw new HotelError('IDENTITY_MISMATCH');
            } else {
                if (!confirmedNewBinding) throw new HotelError('HOTEL_ACCOUNT_CONNECT_REQUIRED');
                if (this.source === 'hilton') hilton.establishHotelBrowserBinding(directory, {version: 1, source: 'hilton', profile: this.profile, extensionId: current.connection.extensionId, establishedAt: Date.now(), ...proof});
                else if (this.source === 'ihg') ihg.writeIhgBinding(directory, {version: 1, source: 'ihg', profile: this.profile, connectionDigest: (current.route as IhgRoute).connectionDigest, installationId, establishedAt: Date.now(), ...proof});
                else marriott.establish(directory, this.profile, marriott.read(directory, this.profile), proof);
            }
            // Every marker was validated and compared in this transaction before
            // clearing either Marriott marker. A late proof never rebinds.
            if (this.source === 'hilton' && current.binding) hilton.clearHiltonRecoverySuppression(directory, current.binding as HotelBrowserBinding);
            if (this.source === 'ihg' && current.binding) ihg.clearIhgRecoverySuppression(directory, current.binding as IhgBinding);
            if (this.source === 'marriott') {
                marriott.clearVerified(directory, this.profile);
                if (current.binding) marriott.clearMarriottRecoverySuppression(directory, this.profile, current.binding as MarriottAccountBinding);
            }
            return this.read(directory, current.transportProfile, current.route);
        });
    }
}
