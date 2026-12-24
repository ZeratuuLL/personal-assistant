import assert from 'node:assert/strict';
import test from 'node:test';
import {errorCodes, methods} from '../../browser-extension/src/hotel/connector/contract.js';
import {hotelAccountStages} from '../../browser-extension/src/hotel/protocol.js';
import {ConnectorError} from '../src/connector/client.js';
import {HotelError} from '../src/errors.js';
import {HiltonAccountTrace, hiltonAccountErrorDisplay, hiltonAccountPhases, hiltonDocumentClasses, labelHiltonAccountError} from '../src/providers/hilton/account-errors.js';

const prefix = 'hilton-account-';
test('the display turns an account step into its printed lines; an unknown step prints nothing', () => {
    for (const phase of hiltonAccountPhases) {
        assert.deepEqual(hiltonAccountErrorDisplay(prefix + phase), ['Stage: ' + phase]);
        assert.deepEqual(hiltonAccountErrorDisplay(prefix + phase + '-at-tab-wait-code-timeout-stage-sdk-false-document-incomplete-document-interactive-polls-99'),
            ['Stage: ' + phase, 'Method: tab.wait', 'Error: timeout', 'Account stage: sdk-false-document-incomplete', 'Document: interactive', 'Polls: 99']);
    }
    for (const method of Object.keys(methods)) assert.deepEqual(hiltonAccountErrorDisplay(prefix + 'initial-session-read-at-' + method.replace('.', '-')), ['Stage: initial-session-read', 'Method: ' + method]);
    for (const code of errorCodes) assert.deepEqual(hiltonAccountErrorDisplay(prefix + 'cleanup-code-' + code), ['Stage: cleanup', 'Error: ' + code]);
    // Every account stage and document class decomposes one way only.
    for (const stage of hotelAccountStages) for (const document of hiltonDocumentClasses)
        assert.deepEqual(hiltonAccountErrorDisplay(prefix + 'final-expired-stage-' + stage + '-document-' + document), ['Stage: final-expired', 'Account stage: ' + stage, 'Document: ' + document]);
    for (const kind of ['initial', 'reproof', 'final']) assert.deepEqual(hiltonAccountErrorDisplay(prefix + kind + '-expired-polls-3'), ['Stage: ' + kind + '-expired', 'Polls: 3']);
    for (const step of [undefined, prefix + 'unknown']) assert.deepEqual(hiltonAccountErrorDisplay(step), [], String(step));
});

test('labelling keeps foreign steps and relabels driver steps and connector codes', () => {
    const trace = new HiltonAccountTrace();
    const early = new HotelError('PROFILE_BUSY');
    assert.equal(labelHiltonAccountError(early, trace), early, 'nothing ran yet');
    assert.equal(labelHiltonAccountError(new HotelError('SESSION_UNKNOWN'), undefined) instanceof HotelError, true);
    trace.beginProof(); trace.enter('session-read'); trace.call('sdk.read'); trace.failed(new ConnectorError('network-error'));
    for (const foreign of ['hilton-pricing-hotel-1-reads-3-at-fetch-rooms-code-network-error', 'hilton-catalog-response-received', 'credential-document']) {
        const error = new HotelError('SITE_CHANGED', foreign);
        assert.equal(labelHiltonAccountError(error, trace), error, foreign);
    }
    const driver = labelHiltonAccountError(new HotelError('NETWORK_ERROR', 'hilton-account-native-request-failed'), trace) as HotelError;
    assert.equal(driver.code, 'NETWORK_ERROR');
    assert.equal(driver.step, 'hilton-account-initial-session-read-at-sdk-read-code-network-error-stage-native-request-failed');
    const bare = labelHiltonAccountError(new HotelError('ACCESS_DENIED', 'hilton-account'), trace) as HotelError;
    assert.equal(bare.step, 'hilton-account-initial-session-read-at-sdk-read-code-network-error');
    const code = labelHiltonAccountError(new HotelError('LOGIN_CANCELLED', 'cancelled'), trace) as HotelError;
    assert.equal(code.step, 'hilton-account-initial-session-read-at-sdk-read-code-cancelled');
    const timeout = labelHiltonAccountError(new HotelError('HOTEL_SEARCH_TIMEOUT'), trace) as HotelError;
    assert.equal(timeout.code, 'HOTEL_SEARCH_TIMEOUT'); assert.equal(timeout.step, 'hilton-account-initial-session-read-at-sdk-read-code-timeout');
    const valid = new HotelError('SESSION_UNKNOWN', 'hilton-account-initial-expired-stage-sdk-pending');
    assert.equal(labelHiltonAccountError(valid, trace), valid);
});
