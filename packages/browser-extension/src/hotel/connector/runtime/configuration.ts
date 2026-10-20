/** Browser transport configuration (R-compose). One per-installation JSON file in
 * the extension directory, written only by the deliberate installer after pairing
 * (BrowserTransportConfiguration) and read by the worker at runtime. It is not a
 * release file: the worker stays inert while it is absent (first start, the
 * installer's pre-pairing load, an upgrade before republication). Page-safe and
 * Node-safe: no browser or Node API here. */
import {digest} from '../schema.js';
import {validDiscovery, type Discovery} from '../transport/wire.js';
import type {ConnectorTransportConfig} from '../transport/worker.js';

export {transportConfigurationFile} from './files.js';
export const transportConfigurationBytes = 32768;

/** Deterministic for a given discovery and token: retries reproduce the persisted inventory. */
export function encodeTransportConfiguration(discovery: Discovery, token: string): string {
    return JSON.stringify({enabled: true, discovery, token}) + '\n';
}
export function parseTransportConfiguration(text: unknown): ConnectorTransportConfig | undefined {
    if (typeof text !== 'string' || text.length > transportConfigurationBytes) return;
    let value: unknown;
    try { value = JSON.parse(text); } catch { return; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const {enabled, discovery, token, ...rest} = value as Record<string, unknown>;
    if (enabled !== true || Object.keys(rest).length || !validDiscovery(discovery) || !digest.check(token)) return;
    return {enabled: true, discovery, token};
}
