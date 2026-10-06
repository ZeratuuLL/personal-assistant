import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Sessions} from '../src/session.js';
import {helperFailure} from '../src/credentials.js';
test('helper failures retain operational, credential and website distinctions',()=>{
 for(const [result,code] of [['failed','UNEXPECTED_RESPONSE'],['not-enrolled','CREDENTIAL_SETUP_REQUIRED'],['accessor-invalid','CREDENTIAL_SETUP_REQUIRED'],['access-denied','CREDENTIAL_ACCESS_DENIED'],['vault-locked','CREDENTIAL_LOCKED'],['credential-rejected','CREDENTIAL_REJECTED'],['network-error','NETWORK_ERROR'],['unknown-page','LOGIN_UNCONFIRMED'],['unsupported','CREDENTIAL_RECOVERY_UNAVAILABLE']] as const)assert.throws(()=>helperFailure(result),{code});
});
