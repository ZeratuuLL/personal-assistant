/** The one composed hello metadata (R-compose; N9a-4-1(c)). The worker runtime and
 * the deliberate installer both import this module, so the discovery the installer
 * publishes is exactly the hello the composed worker accepts. */
import {connectorCapabilities, connectorProtocol} from '../contract.js';
import type {ConnectorHello} from '../transport/wire.js';

/** Must equal manifest.hotel.json `version` (asserted by the runtime tests). */
export const connectorRelease = '1.0.0';
export const connectorRegistryVersion = 1;
/** N1 session methods, every composed executor method and the extended
 * capabilities: everything N0 defines. The composed worker refuses to start
 * unless its sessions advertise exactly this set. */
export const composedCapabilities: readonly string[] = Object.freeze([...connectorCapabilities]);
export function connectorHello(build: string, release: string = connectorRelease): ConnectorHello {
    return {release, build, protocol: {major: connectorProtocol.major, minor: connectorProtocol.minor}, capabilities: [...composedCapabilities], registryVersion: connectorRegistryVersion};
}
