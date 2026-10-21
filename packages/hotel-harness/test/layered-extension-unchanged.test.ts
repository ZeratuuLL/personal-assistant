import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';

// The layered search is harness-only: the extension and the Keychain accessor stay as on main.
test('the branch changes neither the browser extension nor the credential accessor',()=>{
 const changed=execFileSync('git',['diff','--name-only','main...HEAD','--','packages/browser-extension','packages/credential-accessor'],{encoding:'utf8'});
 assert.equal(changed,'');
});
