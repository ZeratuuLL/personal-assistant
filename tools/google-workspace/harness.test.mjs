import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,copyFileSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

function fixture(t, exitCode=0) {
  const root=mkdtempSync(join(tmpdir(),'google-launcher-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'tools/google-workspace'),{recursive:true});
  mkdirSync(join(root,'bin'));
  copyFileSync(new URL('./harness.mjs',import.meta.url),join(root,'tools/google-workspace/harness.mjs'));
  const log=join(root,'args.json');
  writeFileSync(join(root,'bin/google'),`#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(log)},JSON.stringify(process.argv.slice(2)));process.exitCode=${exitCode};\n`,{mode:0o700});
  return {run:args=>spawnSync(process.execPath,[join(root,'tools/google-workspace/harness.mjs'),...args],{encoding:'utf8'}),args:()=>JSON.parse(readFileSync(log,'utf8'))};
}
test('raw wrapper routes every operation through profile-aware Python interface with intact arguments',t=>{
  const f=fixture(t);
  const args=['--source','google','--profile','sample','gmail','users','messages','list','--params','{"q":"literal $(not-a-shell)"}'];
  assert.equal(f.run(args).status,0);
  assert.deepEqual(f.args(),['raw',...args]);
});
test('raw wrapper preserves failed operation exit and does not replay',t=>{
  const f=fixture(t,4);
  assert.equal(f.run(['calendar','events','patch']).status,4);
  assert.deepEqual(f.args(),['raw','calendar','events','patch']);
});
test('help goes through public-command policy in the shared interface',t=>{
  const f=fixture(t);
  assert.equal(f.run(['--help']).status,0);
  assert.deepEqual(f.args(),['raw','--help']);
});
