import test from 'node:test';
import assert from 'node:assert/strict';
import {hotelProtocolVersion} from '../../browser-extension/src/hotel/protocol-version.js';
import {ihgWorkerExtensionMarker} from '../../browser-extension/src/hotel/ihg-worker-marker.js';
import {ihgAccountVersion} from '../../browser-extension/src/hotel/protocol.js';
import {hotelHiltonRecovery,hotelIhgRecovery,hotelMarriottRecovery} from '../../browser-extension/src/hotel/compatibility.mjs';

test('runtime values and literal declarations retain the current compatibility contracts',()=>{
 const versions:{hotelProtocol:19;ihgAccount:15;hotelIhgAccount:'ihg-account-15';hotelHiltonRecovery:'ordinary-extension-v14';hotelIhgRecovery:'ordinary-extension-v2';hotelMarriottRecovery:'ordinary-extension-v6'}={
  hotelProtocol:hotelProtocolVersion,ihgAccount:ihgAccountVersion,hotelIhgAccount:ihgWorkerExtensionMarker,hotelHiltonRecovery,hotelIhgRecovery,hotelMarriottRecovery,
 };
 assert.deepEqual(versions,{hotelProtocol:19,ihgAccount:15,hotelIhgAccount:'ihg-account-15',hotelHiltonRecovery:'ordinary-extension-v14',hotelIhgRecovery:'ordinary-extension-v2',hotelMarriottRecovery:'ordinary-extension-v6'});
 assert.equal(ihgWorkerExtensionMarker,`ihg-account-${ihgAccountVersion}`);
});
