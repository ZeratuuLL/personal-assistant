import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const clientModule=new URL('../../credential-client/src/client.ts',import.meta.url).href;

// The client runs in a child process whose HOME is a new, empty working folder
// under this checkout's ignored .dev/. No accessor is installed there and none is
// started: a well-formed name passes the argument check and stops at the missing
// installation; a malformed one never reaches it. Every directory below equals the
// one the client derives, so only the name check can reject.
test('the accessor client accepts a dotted profile alias and keeps source names undotted',t=>{
 const home=fileURLToPath(new URL(`../../../.dev/test-work/credential-client-profile/${randomUUID()}`,import.meta.url));
 fs.mkdirSync(path.dirname(home),{recursive:true});fs.mkdirSync(home,{mode:0o700});
 t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const tooLong='a'.repeat(16)+'.'+'b'.repeat(16);
 const cases:[source:string,profile:string][]=[['hilton','lifeng.wei'],['hilton','lifeng_wei'],['hilton','a..b'],['hilton','.a'],['hilton','a.'],['hilton','a\n'],['hilton',tooLong],['hil.ton','fixture']];
 const script=`import {callCredentialAccessor} from ${JSON.stringify(clientModule)};
import os from 'node:os';import path from 'node:path';
if(os.homedir()!==${JSON.stringify(home)})throw new Error('HOME isolation failed');
const codes=[];
for(const [source,profile] of ${JSON.stringify(cases)}){
 const directory=path.join(os.homedir(),'Library','Application Support','Personal Assistant','browser-profiles',source,profile);
 try{await callCredentialAccessor('status',source,profile,directory);codes.push('started');}catch(error){codes.push(error.code);}
}
process.stdout.write(JSON.stringify(codes));`;
 const child=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',script],{cwd:path.resolve('.'),env:{...process.env,HOME:home},encoding:'utf8',timeout:20_000,killSignal:'SIGKILL'});
 assert.equal(child.status,0,child.stderr);
 const accepted='KEYCHAIN_ACCESSOR_UPDATE_REQUIRED',rejected='INVALID_INPUT';
 assert.deepEqual(JSON.parse(child.stdout),[accepted,accepted,rejected,rejected,rejected,rejected,rejected,rejected]);
});
