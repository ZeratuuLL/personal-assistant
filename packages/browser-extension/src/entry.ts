/** The single classic MV3 entry. Register both consumers synchronously on the
 * same Chrome event hub. */
import type {ChromeApi} from './chrome/api.js';
import {sharedChrome} from './chrome/events.js';
import {startFlightWorker} from './worker.js';
import {preparedLaneCredentials} from './flight/lane-credentials.js';
import {connectorBuild} from './hotel/connector/runtime/build.js';
import {startConnectorRuntime} from './hotel/connector/runtime/composition.js';

declare const chrome: ChromeApi;
const api = sharedChrome(chrome);
// The lanes relay the signed worker's prepared fill into the connector's prepared credential channel.
startFlightWorker(api, {laneCredentials: preparedLaneCredentials(api.storage.local)});
startConnectorRuntime(api, {build: connectorBuild});
