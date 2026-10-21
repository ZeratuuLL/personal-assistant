import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';

// The Keychain accessor stays as on main (the extension changes were approved on 2026-10-21).
test('the branch does not change the credential accessor',()=>{
 const changed=execFileSync('git',['diff','--name-only','main...HEAD','--','packages/credential-accessor'],{encoding:'utf8'});
 assert.equal(changed,'');
});
