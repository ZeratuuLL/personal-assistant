import {realHome} from './isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

// Flight run logs default to runs/flight under HOME. A test that runs the CLI or a log
// writer in its own process must therefore have its own HOME, or the device's real
// application folder collects fixture logs.
const here=path.dirname(fileURLToPath(import.meta.url)),checkout=path.resolve(here,'..','..','..');
const realRuns=path.join(realHome,'Library','Application Support','Personal Assistant','runs','flight');
const listing=()=>fs.existsSync(realRuns)?fs.readdirSync(realRuns).sort():[];

test('every test that loads the CLI or the log writers has its own HOME',()=>{
 for(const name of fs.readdirSync(here).filter(name=>name.endsWith('.test.ts'))){
  const text=fs.readFileSync(path.join(here,name),'utf8');
  if(!/src\/(cli|diagnostics)\.(js|ts)/.test(text))continue;
  assert.ok(text.includes("'./isolated-home.js'")||/\bHOME\s*[:=]/.test(text),`${name} runs flight code that logs under HOME without its own HOME`);
 }
});

test('running the tests that log through the CLI adds nothing to the real application folder',()=>{
 const before=listing();
 // The same launch a plain suite run uses, with the caller's real HOME.
 const env:NodeJS.ProcessEnv={...process.env,HOME:realHome};delete env.NODE_TEST_CONTEXT;
 const files=['auth-setup','source-cache','filter-capabilities','diagnostics','alaska-check-signed-out'].map(name=>path.join(here,name+'.test.ts'));
 const run=spawnSync(process.execPath,['--import','tsx','--test',...files],{cwd:checkout,env,encoding:'utf8',timeout:120_000});
 assert.match(run.stdout,/^ℹ tests [1-9]\d*$/m,run.stderr);
 assert.deepEqual(listing(),before);
});
