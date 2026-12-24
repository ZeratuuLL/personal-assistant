// Which error code the person sees for each Expedia access failure.
import test from 'node:test';
import assert from 'node:assert/strict';
import {FlightError,type ErrorCode} from '../src/errors.js';
import {createExpediaSource} from '../src/providers/expedia.js';
import {ExpediaAccessError,ExpediaError} from '../../expedia/src/index.js';
import {StoreError} from '../../expedia/src/credential-store.js';
import {ExpediaPromptError} from '../../expedia/src/prompt.js';

// The check and enrollment never search.
const noSearch=async():Promise<never>=>{throw Error('A check or enrollment must not search');};

test('the check and enrollment keep each failure kind distinct',async()=>{
 const failures:[unknown,ErrorCode][]=[
  [new ExpediaAccessError('not-enrolled'),'KEYCHAIN_SETUP_REQUIRED'],
  [new ExpediaError({kind:'signup-rejected',endpoint:'signup',status:400}),'KEYCHAIN_SETUP_REQUIRED'],
  [new StoreError('keychain-locked'),'KEYCHAIN_LOCKED'],
  [new StoreError('invalid-record'),'ACCOUNT_BINDING_INVALID'],
  [new StoreError('busy'),'PROFILE_BUSY'],
  ...(['lock-lost','timeout','conflict','store-unavailable','closed'] as const).map((kind):[unknown,ErrorCode]=>[new StoreError(kind),'EXPEDIA_STORE_FAILED']),
  [new StoreError('cancelled'),'LOGIN_CANCELLED'],
  [new ExpediaPromptError('cancelled'),'LOGIN_CANCELLED'],
  [new ExpediaPromptError('login-timeout'),'LOGIN_TIMEOUT'],
  [new ExpediaAccessError('mail-sign-in-unfinished'),'EXPEDIA_GOOGLE_SIGN_IN_UNFINISHED'],
  [new ExpediaAccessError('no-mailbox'),'EXPEDIA_MAILBOX_REQUIRED'],
  [new ExpediaAccessError('mailbox-unreadable'),'EXPEDIA_MAILBOX_UNREADABLE'],
  [new ExpediaAccessError('code-email-missing'),'EXPEDIA_CODE_EMAIL_NOT_FOUND'],
  [new ExpediaAccessError('code-email-unread'),'EXPEDIA_CODE_EMAIL_UNREADABLE'],
  [new ExpediaError({kind:'verification-locked',endpoint:'verify',status:400}),'EXPEDIA_VERIFICATION_FAILED'],
  [new ExpediaAccessError('no-sole-profile'),'EXPEDIA_EMAIL_CHECK_REQUIRED'],
  [new ExpediaAccessError('verification-pending'),'EXPEDIA_VERIFICATION_PENDING'],
  [new ExpediaAccessError('verification-required'),'ACCOUNT_VERIFICATION_REQUIRED'],
  [new ExpediaAccessError('access-expired'),'ACCOUNT_VERIFICATION_REQUIRED'],
  [new ExpediaAccessError('tenant-mismatch'),'IDENTITY_MISMATCH'],
  [new ExpediaAccessError('contact-mismatch'),'IDENTITY_MISMATCH'],
  // A refusal and a quota answer are never read as expired access.
  [new ExpediaError({kind:'refused',endpoint:'tenant',status:403}),'EXPEDIA_ACCESS_REFUSED'],
  [new ExpediaError({kind:'rate-limited',endpoint:'tenant',status:429}),'EXPEDIA_RATE_LIMITED'],
  [new ExpediaError({kind:'unavailable',endpoint:'tenant',status:503}),'EXPEDIA_UNAVAILABLE'],
  [new ExpediaError({kind:'network',endpoint:'tenant'}),'EXPEDIA_NETWORK_ERROR'],
  [new ExpediaError({kind:'invalid-request',endpoint:'flights',status:400}),'INVALID_INPUT'],
  [new ExpediaError({kind:'unexpected',endpoint:'tenant',status:418}),'UNEXPECTED_RESPONSE'],
  [new Error('token=synthetic-secret'),'UNEXPECTED_RESPONSE'],
 ];
 for(const [failure,code] of failures){
  const failing=createExpediaSource({searchFlights:noSearch,checkAccess:async()=>{throw failure;},enrollContact:async()=>{throw failure;}});
  for(const attempt of [failing.checkAuthentication('home'),failing.enrollContact('home')])
   await assert.rejects(attempt,error=>error instanceof FlightError&&error.code===code&&!/synthetic-secret/.test(error.message),code);
 }
});
