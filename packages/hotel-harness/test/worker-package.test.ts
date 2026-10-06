import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {hotelProtocolVersion} from '../../browser-extension/src/hotel/protocol-version.js';
import {ihgWorkerExtensionMarker} from '../../browser-extension/src/hotel/ihg-worker-marker.js';
import {ihgAccountVersion} from '../../browser-extension/src/hotel/protocol.js';
// v12: the additive IHG marker follows the IHG account protocol; accessor-read keys are unchanged.
test('the worker build declares the current IHG account marker literally',()=>{
 assert.equal(ihgWorkerExtensionMarker,`ihg-account-${ihgAccountVersion}`);assert.equal(ihgWorkerExtensionMarker,'ihg-account-15');
 const source=fs.readFileSync(path.resolve('packages/credential-worker/build.mjs'),'utf8');
 assert.ok(source.includes(`const ihgExtension='${ihgWorkerExtensionMarker}';`),'build.mjs marker matches');
 assert.ok(source.includes("hotelIhgRecovery:'ordinary-extension-v2',hotelIhgAccount:ihgExtension"),'additive beside the unchanged IHG recovery capability');
});
