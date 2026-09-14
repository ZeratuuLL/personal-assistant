import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

test('official credential-worker package starts outside a checkout without accessing repository configuration', {timeout:60000},()=>{
 const built=spawnSync(process.execPath,[path.resolve('packages/credential-worker/build.mjs')],{encoding:'utf8',timeout:45000});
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
