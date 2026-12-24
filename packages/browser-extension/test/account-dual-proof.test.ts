import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {classifyAccountProofs,type AccountProof} from '../src/account-protocol.js';

// All identities, proofs and browser effects are synthetic and in memory.
const intended='SYNTHETIC_INTENDED',other='SYNTHETIC_OTHER',third='SYNTHETIC_THIRD';
const proof=(identity:string,letter:string):AccountProof=>({salt:letter.repeat(64),identityDigest:createHash('sha256').update(letter.repeat(64)+'\0'+identity).digest('hex')});
const primary=proof(intended,'a'),secondary=proof(intended,'b'),conflicting=proof(other,'c');

test('proof classification hashes independently salted proofs and does not compare their digests',async()=>{
 assert.notEqual(primary.identityDigest,secondary.identityDigest);
 assert.equal(await classifyAccountProofs(primary,secondary,intended),'match');
 assert.equal(await classifyAccountProofs(primary,conflicting,intended),'binding-conflict');
 assert.equal(await classifyAccountProofs(primary,conflicting,other),'binding-conflict');
 assert.equal(await classifyAccountProofs(primary,conflicting,third),'identity-mismatch');
 assert.equal(await classifyAccountProofs(primary,undefined,intended),'match');
 assert.equal(await classifyAccountProofs(primary,undefined,other),'identity-mismatch');
});

