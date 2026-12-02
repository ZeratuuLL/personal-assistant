// The human-step line must reach the caller while the command is still waiting.
// A job runner gives the command a file for standard output and reads that file
// while the job runs, so each case starts the real command as its own process
// with standard output going to a file, and reads the file while the process is
// alive and waiting on the (doubled) human step.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const here=path.dirname(fileURLToPath(import.meta.url));
const scratchRoot=path.join(here,'..','..','..','.dev','test-scratch',`readiness-${process.pid}`);
test.after(()=>fs.rmSync(scratchRoot,{recursive:true,force:true}));
const S='Human login is still needed. This attempt timed out after 10 minutes. Make sure the person is available to sign in before calling this tool again.';
const pause=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));

for(const mode of ['search','login'] as const)for(const source of ['alaska','delta','united'] as const)
test(`${mode==='search'?'a search that needs the person':'auth login'} (${source}): the prompt line is in the output file before the wait ends`,async()=>{
 const scratch=path.join(scratchRoot,mode+'-'+source);fs.mkdirSync(scratch,{recursive:true});
 const outFile=path.join(scratch,'stdout'),errFile=path.join(scratch,'stderr');
 const out=fs.openSync(outFile,'w'),err=fs.openSync(errFile,'w');
 const child=spawn(process.execPath,['--import','tsx',path.join(here,'fixtures','readiness','command.ts'),mode,source,scratch],{stdio:['pipe',out,err]});
 fs.closeSync(out);fs.closeSync(err);
 const ended=new Promise<number|null>(resolve=>child.once('close',code=>resolve(code)));
 const prompt=`Complete login or verification for profile 'fixture' with ${source} in the browser page. This request will resume automatically; close the tab to cancel.\n`;
 let code:number|null=null;
 try{
  // Wait for the line to appear in the file, as a job-status read would see it.
  const started=performance.now();
  while(!fs.readFileSync(outFile,'utf8').includes(prompt)){
   assert.equal(child.exitCode,null,'The command ended before any prompt: '+fs.readFileSync(errFile,'utf8'));
   assert.ok(performance.now()-started<9_000,'No prompt reached the output file while the command waited');
   await pause(25);
  }
  // The command is still running and still waiting on the human step.
  await pause(200);
  assert.equal(child.exitCode,null,'The command is still waiting');
  assert.equal(fs.readFileSync(outFile,'utf8').split(prompt).length-1,1,'The prompt is printed once');
  assert.equal(fs.readFileSync(errFile,'utf8'),'','Nothing else was reported yet');
 }finally{
  // On every path, passing or failing: let the human step end, then wait for the
  // process. One that has not exited after five seconds is killed and awaited,
  // so a failing case can neither hang nor leave a process behind.
  child.stdin!.end();
  const timer=setTimeout(()=>child.kill('SIGKILL'),5_000);
  try{code=await ended;}finally{clearTimeout(timer);}
 }
 // The human step ends without a login: the usual outcome follows, after the prompt.
 assert.equal(code,57);
 assert.ok(fs.readFileSync(errFile,'utf8').includes('LOGIN_TIMEOUT: '+S));
 assert.equal(fs.readFileSync(outFile,'utf8').split(prompt).length-1,1);
});
