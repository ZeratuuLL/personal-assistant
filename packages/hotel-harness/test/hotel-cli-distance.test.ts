import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
const base=['search','--profile','synthetic','--destination','Synthetic City','--check-in','2099-11-23','--check-out','2099-11-26','--adults','2'];

test('CLI rejects incomplete, malformed and unsupported distance criteria before saved account or browser work',t=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'hotel-distance-cli-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const cases=[
  ['--source','ihg','--max-distance','10'],
  ['--source','ihg','--distance-unit','mi'],
  ['--source','ihg','--max-distance','0','--distance-unit','km'],
  ['--source','ihg','--max-distance','Infinity','--distance-unit','km'],
  ['--source','ihg','--max-distance','10','--distance-unit','miles'],
 ];
 for(const flags of cases){
  const child=spawnSync(process.execPath,['--import','tsx',cli,...base,...flags],{encoding:'utf8',timeout:10000,env:{...process.env,HOME:home,TMPDIR:home}});
  assert.equal(child.status,1,child.stderr);assert.match(child.stderr,/INVALID_SEARCH/);assert.doesNotMatch(child.stderr,/PROFILE_|BROWSER_|CREDENTIAL_/);
 }
 const dataDirectory=path.join(home,'Library','Application Support','Personal Assistant');
 assert.deepEqual(fs.readdirSync(dataDirectory),['runs'],'invalid distance may write diagnostics but must not initialize saved account or browser state');
 assert.deepEqual(fs.readdirSync(path.join(dataDirectory,'runs')),['debug']);
});
