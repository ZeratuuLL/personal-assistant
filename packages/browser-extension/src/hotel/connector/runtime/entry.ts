/** The Hotels 1.0 service-worker entry (hotel-bundle.json `worker.js`). A classic
 * MV3 worker: the packaged, frozen injection set is loaded with one synchronous
 * importScripts before connector initialization (Ruling 7); every listener is
 * registered synchronously by startConnectorRuntime. The 0.3 worker
 * (src/hotel/worker.ts) remains in the tree but is not shipped. */
import type {RuntimeApi} from './api.js';
import {connectorBuild} from './build.js';
import {startConnectorRuntime} from './composition.js';

declare function importScripts(...urls: string[]): void;
declare const chrome: RuntimeApi;
importScripts('hotel-injections.js');
startConnectorRuntime(chrome, {build: connectorBuild});
