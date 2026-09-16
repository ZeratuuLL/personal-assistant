import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
const command=['--import','tsx','scripts/hotel-observation/marriott-native-search.mts'];
const flags=['--source','marriott','--profile','synthetic','--connection-source','hilton','--connection-profile','synthetic','--destination','Miami','--option-label','MiamiFL, USA'];
test('fixed CLI rejects missing developer opt-in before connection access with actionable guidance',()=>{
 const env={...process.env};delete env.HOTEL_DEV_OBSERVATION;
 const result=spawnSync(process.execPath,[...command,...flags],{env,encoding:'utf8'});
 assert.equal(result.status,1);assert.equal(result.stdout,'');assert.match(result.stderr,/MARRIOTT_NATIVE_SEARCH_DEVELOPMENT_ONLY:.*HOTEL_DEV_OBSERVATION=1/);assert.doesNotMatch(result.stderr,/check-in|Chrome is installed/);
});
test('fixed CLI rejects duplicate flags and unsafe label without echoing caller data',()=>{
 for(const args of [[...flags,'--destination','Orlando'],[...flags.slice(0,-1),'person@example.com'],flags.slice(0,-2)]){
  const result=spawnSync(process.execPath,[...command,...args],{env:{...process.env,HOTEL_DEV_OBSERVATION:'1'},encoding:'utf8'});
  assert.equal(result.status,1);assert.equal(result.stdout,'');assert.match(result.stderr,/INVALID_MARRIOTT_NATIVE_SEARCH_INPUT:.*--destination PLACE/);assert.doesNotMatch(result.stderr,/person@example.com|check-in/);
 }
});
