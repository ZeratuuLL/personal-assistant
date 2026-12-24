import type {ChromeApi} from './chrome/api.js';
import {tabScopes} from './chrome/tab-scope.js';
import {parseFlightBridgeConfig, type FlightBridgeConfig} from './flight/bridge-config.js';
import {flightLanesFile, parseFlightLanes} from './flight/lanes-config.js';
import {startFlightLanes, type LaneCredentialHandler, type LaneExecutorFactory} from './flight/lanes.js';
import {flightPrimitiveExecutor} from './flight/primitive-executor.js';
import {randomNonce} from './primitives/handshake.js';
import {wakeAlarm} from './hotel/connector/runtime/composition.js';
export const flightBridgeFile = 'flight-bridge.json';
export interface FlightWorkerOptions {
  readFile?(name: string): Promise<string | undefined>;
  socketFactory?(url: string): WebSocket;
  /** The per-lane primitive executor; G0's createPrimitiveExecutor by default. */
  primitiveExecutor?: LaneExecutorFactory;
  /** K's prepared credential channel for the lanes; without it no lane advertises prepared credentials. */
  laneCredentials?: LaneCredentialHandler;
}
export interface FlightWorker {wake(): Promise<void>}
// The Flights worker connects one lane per airline (flight-lanes.json, protocol v5)
// and runs browser primitives only. Every airline workflow runs in the local flight
// harness. flight-bridge.json supplies the device token and the base port the lane
// ports are checked against; the extension opens no connection on the base port.
export function startFlightWorker(chrome: ChromeApi, options: FlightWorkerOptions = {}): FlightWorker {
  const api = tabScopes(chrome).api;
  const read = options.readFile ?? (async (name: string) => {
    try { const response = await fetch(api.runtime.getURL(name), {cache:'no-store'}); return response.ok ? await response.text() : undefined; }
    catch { return undefined; }
  });
  const openSocket = options.socketFactory ?? ((url: string) => new WebSocket(url));
  let config: FlightBridgeConfig | undefined;
  let lanes: {connect(): void} | undefined;
  const epoch = randomNonce();
  const primitiveExecutor = options.primitiveExecutor ?? flightPrimitiveExecutor();
  const hostPermissions = () => api.runtime.getManifest().host_permissions ?? [];
  async function wake(): Promise<void> {
    try {
      config ??= parseFlightBridgeConfig(await read(flightBridgeFile) ?? '');
      if (!lanes && config) {
        const lanesConfig = parseFlightLanes(await read(flightLanesFile) ?? '', Number(new URL(config.url).port));
        if (lanesConfig) lanes = startFlightLanes({api, token: config.token, config: lanesConfig, executor: primitiveExecutor,
          openSocket, hostPermissions, epoch, ...(options.laneCredentials ? {credentials: options.laneCredentials} : {})});
      }
      lanes?.connect();
    } catch { void api.action.setBadgeText({text: 'ERR'}).catch(() => {}); }
  }
  api.runtime.onInstalled.addListener(() => { void wake(); });
  api.runtime.onStartup.addListener(() => { void wake(); });
  api.alarms.onAlarm.addListener(alarm => { if (alarm.name === wakeAlarm) void wake(); });
  void wake();
  return {wake};
}
