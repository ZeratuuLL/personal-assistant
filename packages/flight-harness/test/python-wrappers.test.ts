import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

const repository=fs.realpathSync(fileURLToPath(new URL('../../../',import.meta.url)));

for(const [wrapper,module,args] of [
  ['slack','packages.slack.client',['call','fixture-tool','--arguments-file','request args.json']],
  ['device-state','packages.device_state.cli',['migrate-slack','--from','old checkout']],
] as const){
  test(`${wrapper} keeps the caller directory and relative arguments while preserving PYTHONPATH`,t=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'python-wrapper-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const caller=path.join(root,'caller');fs.mkdirSync(caller);
    const fakeBin=path.join(root,'bin');fs.mkdirSync(fakeBin);
    fs.writeFileSync(path.join(fakeBin,'uv'),`#!/usr/bin/env node
console.log(JSON.stringify({cwd:process.cwd(),pythonpath:process.env.PYTHONPATH,args:process.argv.slice(2)}));
`,{mode:0o700});
    for(const previous of [undefined,'', '/fixture/one:/fixture/two']){
      const env:NodeJS.ProcessEnv={...process.env,PATH:fakeBin+path.delimiter+process.env.PATH};
      if(previous===undefined)delete env.PYTHONPATH;
      else env.PYTHONPATH=previous;
      const result=spawnSync(path.join(repository,'bin',wrapper),args,{cwd:caller,env,encoding:'utf8'});
      assert.equal(result.status,0,result.stderr);
      const observed=JSON.parse(result.stdout);
      assert.equal(observed.cwd,fs.realpathSync(caller));
      assert.equal(observed.pythonpath,repository+(previous?':'+previous:''));
      assert.deepEqual(observed.args,['run','--frozen','--project',repository,'python','-m',module,...args]);
    }
  });
}
