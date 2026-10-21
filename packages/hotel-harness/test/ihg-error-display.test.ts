import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hotelAccountStages } from '../../browser-extension/src/hotel/protocol.js';
import { ihgErrorDisplay,ihgLayerSteps } from '../src/providers/ihg/errors.js';

test('IHG error display shows only complete steps of its closed grammar',()=>{
 for(const step of ihgLayerSteps)assert.deepEqual(ihgErrorDisplay('ihg-layer-'+step),['Stage: '+step]);
 for(const stage of hotelAccountStages)assert.deepEqual(ihgErrorDisplay('ihg-account-'+stage),['Stage: account','Account stage: '+stage]);
 assert.deepEqual(ihgErrorDisplay('ihg-host-timeout'),['Browser connection: request timed out; search stage unavailable.']);
 for(const step of [undefined,'','ihg-unknown','ihg-layer-','ihg-layer-results-cards-secret','ihg-account-secret','prefix-ihg-layer-tab','ihg-layer-tab\nprivate'])assert.deepEqual(ihgErrorDisplay(step),[],String(step));
});
