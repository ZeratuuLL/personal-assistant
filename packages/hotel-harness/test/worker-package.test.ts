import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {hotelProtocolVersion} from '../../browser-extension/src/hotel/protocol-version.js';
import {hyattWorkerExtensionMarker} from '../../browser-extension/src/hotel/hyatt-worker-marker.js';
import {hyattAccountVersion} from '../../browser-extension/src/hotel/hyatt-account-protocol.js';
import {hyattRecoveryVersion} from '../../browser-extension/src/hotel/hyatt-recovery-protocol.js';
import {hyattBootstrapVersion} from '../../browser-extension/src/hotel/hyatt-bootstrap-protocol.js';
import {ihgWorkerExtensionMarker} from '../../browser-extension/src/hotel/ihg-worker-marker.js';
import {ihgAccountVersion} from '../../browser-extension/src/hotel/protocol.js';

// The build script's literal marker must follow every Hyatt extension version bump.
test('the worker build declares the current Hyatt extension marker literally',()=>{
 assert.equal(hyattWorkerExtensionMarker,`hyatt-account-${hyattAccountVersion}-recovery-${hyattRecoveryVersion}-bootstrap-${hyattBootstrapVersion}`);
 assert.equal(hyattWorkerExtensionMarker,'hyatt-account-12-recovery-6-bootstrap-19');
 const source=fs.readFileSync(path.resolve('packages/credential-worker/build.mjs'),'utf8');
 assert.ok(source.includes(`const hyattExtension='${hyattWorkerExtensionMarker}';`),'build.mjs marker matches');
 assert.ok(source.includes("hotelHyattRecovery:'ordinary-extension-v3'"),'the accessor bootstrap capability stays v3');
});
// v12: the additive IHG marker follows the IHG account protocol; accessor-read keys are unchanged.
test('the worker build declares the current IHG account marker literally',()=>{
 assert.equal(ihgWorkerExtensionMarker,`ihg-account-${ihgAccountVersion}`);assert.equal(ihgWorkerExtensionMarker,'ihg-account-15');
 const source=fs.readFileSync(path.resolve('packages/credential-worker/build.mjs'),'utf8');
 assert.ok(source.includes(`const ihgExtension='${ihgWorkerExtensionMarker}';`),'build.mjs marker matches');
 assert.ok(source.includes("hotelIhgRecovery:'ordinary-extension-v2',hotelIhgAccount:ihgExtension"),'additive beside the unchanged IHG recovery capability');
});

test('official credential-worker package starts outside a checkout without accessing repository configuration', {timeout:60000},()=>{
 const built=spawnSync(process.execPath,[path.resolve('packages/credential-worker/build.mjs')],{encoding:'utf8',timeout:45000});
 const manifest=JSON.parse(fs.readFileSync(path.resolve('dist/credential-worker/manifest.json'),'utf8'));
 assert.ok(manifest.sources.includes('ihg')&&manifest.sources.includes('marriott'));
 assert.ok(manifest.recovery.includes('ihg')&&manifest.recovery.includes('marriott'));
 assert.equal(manifest.hotelProtocol,hotelProtocolVersion);
 assert.equal(manifest.hotelIhgRecovery,'ordinary-extension-v2');assert.equal(manifest.hotelIhgAccount,ihgWorkerExtensionMarker);
 // The accessor reads this sealed manifest with a 4 KiB limit.
 assert.ok(Buffer.byteLength(fs.readFileSync(path.resolve('dist/credential-worker/manifest.json')))<=4096);
 assert.ok(manifest.recovery.includes('hilton'));
 assert.equal(manifest.hotelHiltonRecovery,'ordinary-extension-v14');
 assert.ok(manifest.recovery.includes('hyatt'));
 // v3: Hyatt bootstrap is dispatched only from the explicit internal mode.
 assert.equal(manifest.hotelHyattRecovery,'ordinary-extension-v3');
 // The exact Hyatt extension protocol set this worker embeds (account/recovery/bootstrap).
 assert.equal(manifest.hotelHyattExtension,hyattWorkerExtensionMarker);
 assert.deepEqual(manifest.accessorProtocol,{minimum:3,maximum:3});
 assert.equal(manifest.hotelMarriottRecovery,'ordinary-extension-v6');
 assert.equal(built.error,undefined);assert.equal(built.status,0,built.stderr);
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'credential-worker-package-'));
 try{
  const installed=path.join(root,'worker');
  fs.cpSync(path.resolve('dist/credential-worker'),installed,{recursive:true});
  // No source tree, repository manifest or browser/credential fixture is present.
  // No arguments and closed stdin must be rejected before any provider work.
  const child=spawnSync(process.execPath,[path.join(installed,'entry.js')],{cwd:root,input:'',encoding:'utf8',timeout:10000});
  assert.equal(child.error,undefined);assert.equal(child.status,1);assert.equal(child.stdout,'failed\n');assert.equal(child.stderr,'');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
