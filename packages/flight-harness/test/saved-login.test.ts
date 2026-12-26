// A refused saved password is not sent again by the next search (Delta, Dec 2026: the same refused login
// went out on every search).
import {scratch} from './isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {holdSavedLogin,releaseSavedLogin,savedLoginHold,settleSavedLogin} from '../src/account/saved-login.js';
import {pricingHeader,pricingNote,savedLoginRefused,signedIn,signInFailed} from '../src/pricing.js';

test('the hold stays in the profile directory until it is released',()=>{
 const directory=scratch('saved-login'),file=path.join(directory,'.saved-login-hold.json');
 assert.equal(savedLoginHold(directory),undefined);
 holdSavedLogin(directory,'unclear');assert.equal(savedLoginHold(directory),'unclear');
 holdSavedLogin(directory,'rejected');assert.equal(savedLoginHold(directory),'rejected');
 assert.equal(fs.statSync(file).mode&0o777,0o600);
 releaseSavedLogin(directory);assert.equal(savedLoginHold(directory),undefined);
});

test('a session found signed in settles an unclear answer, not a refusal',()=>{
 const directory=scratch('saved-login-settled');
 holdSavedLogin(directory,'unclear');settleSavedLogin(directory);assert.equal(savedLoginHold(directory),undefined);
 holdSavedLogin(directory,'rejected');settleSavedLogin(directory);assert.equal(savedLoginHold(directory),'rejected');
});

test('the result says the saved login was refused and how to save it again',()=>{
 const failed=savedLoginRefused(signInFailed('not_accepted'),'delta','fixture'),person=savedLoginRefused(signedIn,'delta','fixture');
 assert.equal(pricingHeader(failed),'Pricing: signed_out sign_in_failed not_accepted');
 assert.equal(pricingHeader(person),'Pricing: signed_in profile_verified');
 for(const session of [failed,person]){
  const note=pricingNote(session)!;
  assert.match(note,/The site did not accept the login saved on this Mac, so searches no longer use it\./);
  assert.ok(note.endsWith('npm run flight -- auth enroll --source delta --profile fixture'));
 }
});
