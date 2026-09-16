import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
const command=['--import','tsx','scripts/hotel-observation/static-cache.mts'];
const flags=['--profile','synthetic','--connection-profile','synthetic'];
test('cache CLI rejects unsafe sources, extra inputs, duplicate and missing flags before device access',()=>{
 for(const args of [[],flags.slice(0,2),[...flags,'--source','hilton'],[...flags,'--source',''],[...flags,'--source','marriott','--source','hyatt'],[...flags,'--profile','duplicate'],[...flags,'--url','https://www.marriott.com/other.js'],[...flags,'--script','caller'],[...flags,'--source','marriott','unexpected']]){
  const result=spawnSync(process.execPath,[...command,...args],{encoding:'utf8',env:{...process.env,HOTEL_DEV_OBSERVATION:'1'},timeout:10000});assert.ifError(result.error);assert.equal(result.status,1);assert.equal(result.stdout,'');assert.match(result.stderr,/^(INVALID_SEARCH|HOTEL_STATIC_CACHE_FAILED):/);assert.doesNotMatch(result.stderr,/SETUP_REQUIRED|Keychain|password/);
 }
});
test('cache CLI preserves default Hyatt and explicit Marriott while requiring developer opt-in',()=>{
 const env={...process.env};delete env.HOTEL_DEV_OBSERVATION;
 for(const args of [flags,[...flags,'--source','hyatt'],[...flags,'--source','marriott']]){
  const result=spawnSync(process.execPath,[...command,...args],{encoding:'utf8',env,timeout:10000});assert.ifError(result.error);assert.equal(result.status,1);assert.equal(result.stdout,'');assert.match(result.stderr,/^INVALID_SEARCH:.*HOTEL_DEV_OBSERVATION=1/);assert.doesNotMatch(result.stderr,/SETUP_REQUIRED|Keychain|password/);
 }
});
