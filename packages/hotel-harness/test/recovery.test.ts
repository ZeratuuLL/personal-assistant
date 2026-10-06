import {test} from 'node:test';
import assert from 'node:assert/strict';
import {hasHiltonSuppressionEvidence} from '../src/recovery.js';

test('every value-free Hilton ambiguous submission category surfaces the suppression boundary',()=>{
 for(const event of ['password-effect-unknown','password-native-invalid','password-submit-not-reached','password-submit-unhandled','password-request-unobserved','password-akamai-replay','password-rhf-invalid','password-rhf-reset','password-submit-no-request','password-response-unfinished','password-response-unrecognized'] as const)assert.equal(hasHiltonSuppressionEvidence([event]),true);
 assert.equal(hasHiltonSuppressionEvidence(['worker-started','unknown-page']),false);
});
