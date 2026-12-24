// Codec for flight-lanes.json: one configured local port per lane. It holds no secret (the
// lanes authenticate with the device token of flight-bridge.json), and it is a separate file
// so connection.json and flight-bridge.json stay byte-identical for the installed signed
// worker, which still uses the base port until its release. Lane ids are opaque source ids
// of the packaged permission data; which lanes exist is the installer's choice.
// Ports are allocated and validated, never derived from the base port: a base of
// 65535 is valid, so offsets could overflow or collide.
import {exactKeys} from '../protocol.js';
import {validSourceId, type SourceId} from '../primitives/source-origins.js';

export const flightLanesFile = 'flight-lanes.json';
/** A lanes file with exactly the lanes `S`. */
export interface FlightLanesConfig<S extends SourceId = SourceId> {version: 1; lanes: Record<S, number>}
/** A lanes file as the extension receives it: any non-empty set of lanes. */
export interface ReceivedFlightLanes {version: 1; lanes: Partial<Record<SourceId, number>>}

const maxBytes = 1024;
const validPort = (value: unknown): value is number => Number.isInteger(value) && Number(value) >= 1024 && Number(value) <= 65535;

/** Distinct ports for known source ids (exactly `sources` when given), none equal to the base port when one is given. */
export function validFlightLanes(value: unknown, basePort?: number, sources?: readonly SourceId[]): value is ReceivedFlightLanes {
  if (!exactKeys(value, ['version', 'lanes']) || value.version !== 1 || !value.lanes || typeof value.lanes !== 'object' || Array.isArray(value.lanes)) return false;
  const ids = Object.keys(value.lanes);
  if (ids.length === 0 || !ids.every(validSourceId) || (sources && !exactKeys(value.lanes, [...sources]))) return false;
  const ports = ids.map(id => (value.lanes as Record<string, unknown>)[id]);
  return ports.every(validPort) && new Set(ports).size === ports.length && (basePort === undefined || !ports.includes(basePort));
}
export function encodeFlightLanes(lanes: Partial<Record<SourceId, number>>, basePort: number): string {
  const config = {version: 1, lanes: Object.fromEntries(Object.keys(lanes).sort().map(id => [id, lanes[id as SourceId]]))};
  if (!validFlightLanes(config, basePort)) throw new Error('invalid flight lanes');
  return JSON.stringify(config);
}
export function parseFlightLanes(text: string, basePort?: number): ReceivedFlightLanes | undefined;
export function parseFlightLanes<S extends SourceId>(text: string, basePort: number | undefined, sources: readonly S[]): FlightLanesConfig<S> | undefined;
export function parseFlightLanes(text: string, basePort?: number, sources?: readonly SourceId[]): ReceivedFlightLanes | undefined {
  if (new TextEncoder().encode(text).byteLength > maxBytes) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return validFlightLanes(value, basePort, sources) ? value : undefined;
  } catch { return undefined; }
}
export const flightLaneUrl = (port: number) => `ws://127.0.0.1:${port}/browser`;
