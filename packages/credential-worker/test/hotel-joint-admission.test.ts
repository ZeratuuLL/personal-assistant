import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {recoverSealedHotel} from '../src/hotel-credential-channel/native-recovery.js';

// No native helper, socket, real profile, device, filesystem fixture or cleanup is involved.
function noFiles(t:TestContext){
    let calls=0;
    const denied=()=>{calls++;throw Error('Unexpected filesystem boundary');};
    for(const name of ['lstatSync','realpathSync','openSync','writeFileSync'] as const)t.mock.method(fs,name,denied);
    return ()=>assert.equal(calls,0);
}

test('hotel worker rejects malformed explicit target before dispatch or private state',async t=>{
    const filesUntouched=noFiles(t),secret={username:'synthetic-user',password:'synthetic-password'};
    let steps=0;
    assert.equal(await recoverSealedHotel('/synthetic-joint-not-created','hilton','fixture',secret,new AbortController().signal,()=>{steps++;},
        {kind:'joint',extensionId:'q'.repeat(32)}),'failed');
    assert.equal(steps,0);assert.deepEqual(secret,{username:'',password:''});filesUntouched();
});
