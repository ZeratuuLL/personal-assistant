import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ihgPricePhases,ihgRewardStatuses } from '../src/providers/ihg/protocol.js';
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
test('IHG display names each separated offers projection gate without response values',()=>{
 const gates=['currency-absent','currency-unsupported','fee-definitions-type','fee-definitions-limit',...['products','rate-plans','offers'].flatMap(list=>['absent','type','limit'].map(kind=>list+'-'+kind)),'result-limit'].map(gate=>'offers-projection-'+gate);
 assert.equal(gates.length,14);
 for(const phase of gates){
  assert.ok((ihgPricePhases as readonly string[]).includes(phase),phase);
  assert.deepEqual(ihgErrorDisplay('ihg-'+phase),['Stage: '+phase]);
  assert.deepEqual(ihgErrorDisplay('ihg-'+phase+'-rewards-captured'),['Stage: '+phase,'Rewards: captured']);
 }
 assert.deepEqual(ihgErrorDisplay('ihg-offers-projection'),['Stage: offers-projection']);
 for(const step of ['ihg-offers-projection-products','ihg-offers-projection-currency','ihg-offers-projection-offers-absent-secret','ihg-offers-projection-USD','ihg-offers-projection-offers-limit-201'])assert.deepEqual(ihgErrorDisplay(step),[],step);
});
test('IHG display distinguishes host timeouts and rejects arbitrary step text',()=>{
 assert.deepEqual(ihgErrorDisplay('ihg-host-timeout'),['Browser connection: request timed out; search stage unavailable.']);
 assert.deepEqual(ihgErrorDisplay('ihg-host-cancelled'),['Browser connection: request cancelled; search stage unavailable.']);
 for(const step of [undefined,'','ihg-unknown','prefix-ihg-offers','ihg-offers-secret','ihg-offers-rewards-secret','ihg-offers-ihg-sdk-error-secret','ihg-offers\nprivate','ihg-offers\u0000','ihg-offers-<script>','ihg-offers-https://example.test/private','ihg-'+ 'x'.repeat(1000),'ihg-host-timeout-secret'])assert.deepEqual(ihgErrorDisplay(step),[]);
});
test('IHG display names each results-navigation acquisition exit and rejects tampered ones',()=>{
 const last=['none','absent','root','route','observed','timeout','document-changed','document-changed-absent','document-changed-same'];
 const exits=['observe-route','observe-stay','compare-different','replaced','late',...['no-results-document','unobserved','unsettled'].flatMap(prefix=>last.map(sample=>prefix+'-'+sample))];
 for(const exit of exits){
  const step='ihg-results-navigation-exit-'+exit;
  assert.deepEqual(ihgErrorDisplay(step),['Stage: results-navigation','Step: '+step],step);
 }
 for(const step of [
  'ihg-results-navigation-exit-',
  'ihg-results-navigation-exit-secret',
  'ihg-results-navigation-exit-unobserved',
  'ihg-results-navigation-exit-unobserved-',
  'ihg-results-navigation-exit-unobserved-document-changed-other',
  'ihg-results-navigation-exit-unobserved-document-changed-absent-Tampa',
  'ihg-results-navigation-exit-late-https://example.invalid/PrivateHotel?id=8675309',
  'ihg-results-navigation-exit-compare-different\nInjected: CanaryCity',
  'ihg-results-navigation-exit-replaced-exit-late',
  'ihg-results-navigation-exit-no-results-document-equivalent',
  'ihg-results-navigation-exit-unsettled-qSrt',
  'ihg-results-request-exit-late',
  'ihg-property-projection-exit-unobserved-timeout',
  'ihg-results-navigation-exit-late-code-timeout',
 ])assert.deepEqual(ihgErrorDisplay(step),[],step);
});
test('IHG display names the classified document-changed refusal of a results read and rejects tampered classes',()=>{
 for(const at of ['','-at-sdk-read','-at-fetch-read'])for(const url of ['equal','equivalent','different'])for(const tab of ['same','absent','other']){
  const step='ihg-property-projection'+at+'-code-document-changed-url-'+url+'-tab-'+tab;
  assert.deepEqual(ihgErrorDisplay(step),['Stage: property-projection','Step: '+step],step);
 }
 for(const step of [
  'ihg-property-projection-at-sdk-read-code-document-changed-url-',
  'ihg-property-projection-at-sdk-read-code-document-changed-url-different',
  'ihg-property-projection-at-sdk-read-code-document-changed-url-different-tab-',
  'ihg-property-projection-at-sdk-read-code-document-changed-url-added-key-tab-same',
  'ihg-property-projection-at-sdk-read-code-document-changed-url-different-tab-same-qSrt',
  'ihg-property-projection-at-sdk-read-code-document-changed-url-qSrt-tab-same',
  'ihg-property-projection-at-sdk-read-code-document-changed-url-different-tab-same\nInjected: CanaryCity',
  'ihg-property-projection-at-sdk-read-code-document-changed-url-https://example.invalid/?qSrt=sBR-tab-same',
  'ihg-property-projection-at-sdk-read-code-timeout-url-different-tab-same',
  'ihg-property-projection-at-sdk-read-code-document-changed-tab-same-url-different',
 ])assert.deepEqual(ihgErrorDisplay(step),[],step);
});
test('2.7.1: IHG display accepts the original refusal class only after the URL/tab samples or directly after -code-document-changed',()=>{
 const classes=['added-key','removed-key','changed-value','reordered-duplicate','path','origin','fragment','pending-navigation','document-replaced','malformed'];
 for(const at of ['','-at-sdk-read','-at-fetch-read'])for(const cls of classes)for(const added of ['yes','no','unknown'])for(const registered of ['same','not-established','unknown'])for(const samples of ['','-url-different-tab-same','-url-equal-tab-absent']){
  const step='ihg-catalog-destination-request'+at+'-code-document-changed'+samples+'-class-'+cls+'-added-only-'+added+'-registered-'+registered;
  assert.deepEqual(ihgErrorDisplay(step),['Stage: catalog-destination-request','Step: '+step],step);
 }
 for(const step of [
  // Wrong position, order or code.
  'ihg-catalog-destination-request-code-document-changed-class-added-key-added-only-yes-registered-same-url-different-tab-same',
  'ihg-catalog-destination-request-class-added-key-added-only-yes-registered-same-code-document-changed',
  'ihg-catalog-destination-request-code-timeout-class-added-key-added-only-yes-registered-same',
  'ihg-results-navigation-exit-late-class-added-key-added-only-yes-registered-same',
  'ihg-catalog-destination-request-code-document-changed-class-added-key-added-only-yes-registered-same-class-added-key-added-only-yes-registered-same',
  // Partial, open or tampered values.
  'ihg-catalog-destination-request-code-document-changed-class-added-key',
  'ihg-catalog-destination-request-code-document-changed-class-added-key-added-only-yes',
  'ihg-catalog-destination-request-code-document-changed-class-qSrt-added-only-yes-registered-same',
  'ihg-catalog-destination-request-code-document-changed-class-added-key-added-only-true-registered-same',
  'ihg-catalog-destination-request-code-document-changed-class-added-key-added-only-yes-registered-changed',
  'ihg-catalog-destination-request-code-document-changed-class-added-key-added-only-yes-registered-same-qSrt',
  'ihg-catalog-destination-request-code-document-changed-class-added-key-added-only-yes-registered-same\nInjected: CanaryCity',
  'ihg-catalog-destination-request-code-document-changed-class-https://example.invalid/?qSrt=sBR-added-only-yes-registered-same',
 ])assert.deepEqual(ihgErrorDisplay(step),[],step);
});
