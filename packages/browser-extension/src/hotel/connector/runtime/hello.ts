/** The one composed hello metadata (R-compose; N9a-4-1(c)). The worker runtime and
 * the deliberate installer both import this module, so the discovery the installer
 * publishes is exactly the hello the composed worker accepts. */
import {connectorProtocol, coreContract, credentialLaneCapability} from '../core-contract.js';
import {observerFinalizeCapability, primitiveCapability, primitiveV12Capability} from '../../../primitives/wire.js';
import {admissionEventsCapability, type ConnectorHello} from '../transport/wire.js';

/** Must equal manifest.json `version` (asserted by the runtime tests). */
declare const __PA_CONNECTOR_RELEASE__: string | undefined;
export const connectorRelease = typeof __PA_CONNECTOR_RELEASE__ === 'string' ? __PA_CONNECTOR_RELEASE__ : '1.0.1';
export const connectorRegistryVersion = 1;
/** The build's set: the session's `operation.*` methods and cleanup observations (core-contract.ts),
 * the reserved credential lane, the admission-span frames, the `primitive` method, its observer finalization and its v1.2 additions. The composed worker refuses to start
 * unless its sessions and transport advertise exactly its composer's set. */
export const composedCapabilities: readonly string[] = Object.freeze([...coreContract.capabilities, credentialLaneCapability, admissionEventsCapability, primitiveCapability, observerFinalizeCapability, primitiveV12Capability]);
/** `capabilities`: the composer's set (default: the build's). */
export function connectorHello(build: string, release: string = connectorRelease, capabilities: readonly string[] = composedCapabilities): ConnectorHello {
    return {release, build, protocol: {major: connectorProtocol.major, minor: connectorProtocol.minor}, capabilities: [...capabilities], registryVersion: connectorRegistryVersion};
}
