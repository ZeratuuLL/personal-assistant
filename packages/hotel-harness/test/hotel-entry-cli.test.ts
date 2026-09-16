import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../../../',import.meta.url));
const base=['--source','hyatt','--profile','unused','--connection-source','hilton','--connection-profile','unused'];
test('developer comparison CLI rejects invalid combinations before device access',()=>{
 for(const args of [
  ['--source','marriott',...base.slice(2),'--active-tab-check'],
  [...base,'--active-tab-check','--active-tab-check'],
  [...base,'--profile','duplicate'],
  ['--source','hyatt','--active-tab-check'],
  [...base,'--active-tab-check=false'],
  [...base,'--active-tab-check','--url','https://example.com/'],
 ]){
  const result=spawnSync(process.execPath,['--import','tsx','scripts/hotel-observation/entry.mts',...args],{cwd:root,encoding:'utf8',timeout:10000,env:{...process.env,HOTEL_DEV_OBSERVATION:'1'}});
  assert.ifError(result.error);assert.equal(result.status,1);assert.equal(result.stdout,'');
  assert.match(result.stderr,/^(INVALID_SEARCH|HOTEL_DISCOVERY_FAILED):/);
  assert.doesNotMatch(result.stderr,/LOCAL_ACCESS|SETUP_REQUIRED|Keychain|password/);
 }
});
