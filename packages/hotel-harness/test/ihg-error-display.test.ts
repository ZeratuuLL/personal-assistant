import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ihgPricePhases,ihgRewardStatuses } from '../../browser-extension/src/hotel/providers/ihg/protocol.js';
import { hotelAccountStages } from '../../browser-extension/src/hotel/protocol.js';
import { ihgErrorDisplay } from '../src/providers/ihg/errors.js';

test('IHG finite error display accepts protocol combinations without guessing prefixes',()=>{
 for(const phase of ihgPricePhases){
  assert.deepEqual(ihgErrorDisplay('ihg-'+phase),['Stage: '+phase]);
  for(const account of hotelAccountStages)assert.deepEqual(ihgErrorDisplay('ihg-'+phase+'-'+account),['Stage: '+phase,'Account stage: '+account]);
  for(const reward of ihgRewardStatuses){
   assert.deepEqual(ihgErrorDisplay('ihg-'+phase+'-rewards-'+reward),['Stage: '+phase,'Rewards: '+reward]);
   assert.deepEqual(ihgErrorDisplay('ihg-'+phase+'-ihg-sdk-error-rewards-'+reward),['Stage: '+phase,'Account stage: ihg-sdk-error','Rewards: '+reward]);
  }
 }
});
test('IHG display distinguishes host timeouts and rejects arbitrary step text',()=>{
 assert.deepEqual(ihgErrorDisplay('ihg-host-timeout'),['Browser connection: request timed out; search stage unavailable.']);
 assert.deepEqual(ihgErrorDisplay('ihg-host-cancelled'),['Browser connection: request cancelled; search stage unavailable.']);
 for(const step of [undefined,'','ihg-unknown','prefix-ihg-offers','ihg-offers-secret','ihg-offers-rewards-secret','ihg-offers-ihg-sdk-error-secret','ihg-offers\nprivate','ihg-offers\u0000','ihg-offers-<script>','ihg-offers-https://example.test/private','ihg-'+ 'x'.repeat(1000),'ihg-host-timeout-secret'])assert.deepEqual(ihgErrorDisplay(step),[]);
});
