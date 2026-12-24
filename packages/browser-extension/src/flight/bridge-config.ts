// Codec for flight-bridge.json. It carries a local bridge token: never log its input or output.
import {BridgeError} from '../errors.js';
import {exactKeys} from '../protocol.js';

export interface FlightBridgeConfig {version: 1; url: string; token: string}

const maxBytes = 4096;

function validConfig(value: unknown): value is FlightBridgeConfig {
  if (!exactKeys(value, ['version','url','token']) || value.version !== 1 ||
      typeof value.url !== 'string' || typeof value.token !== 'string') return false;
  const port = Number(/^ws:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/browser$/.exec(value.url)?.[1]);
  return port >= 1024 && port <= 65535 && /^[a-f0-9]{64}$/.test(value.token);
}

export function encodeFlightBridgeConfig({port,token}: {port: number; token: string}): string {
  const config = {version:1, url:`ws://127.0.0.1:${port}/browser`, token};
  if (!validConfig(config)) throw new BridgeError('BRIDGE_STATE_INVALID');
  return JSON.stringify(config);
}

export function parseFlightBridgeConfig(text: string): FlightBridgeConfig | undefined {
  if (new TextEncoder().encode(text).byteLength > maxBytes) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return validConfig(value) ? value : undefined;
  } catch { return undefined; }
}
