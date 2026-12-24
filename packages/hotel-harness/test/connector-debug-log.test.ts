import test from 'node:test';
import assert from 'node:assert/strict';

test('a buffer-exhausted refusal logs its value-free budget stage and KiB counts', async () => {
    const {failureShape} = await import('../src/connector/debug-log.js');
    const {ConnectorError} = await import('../../browser-extension/src/hotel/connector/transport/wire.js');
    const {budgetDiagnostic} = await import('../../browser-extension/src/hotel/connector/contract.js');
    const error = new ConnectorError('buffer-exhausted', budgetDiagnostic('reply', {publicBytes: 10 * 1024, privateBytes: 3 * 1024 * 1024, captureBytes: 1}, 5 * 1024 * 1024));
    assert.deepEqual(failureShape(error), {outcome: 'error', code: 'buffer-exhausted', refusal: {budgetStage: 'reply', budgetPublicKiB: 10, budgetPrivateKiB: 3072, budgetCaptureKiB: 1, budgetRequestKiB: 5120, budgetLimitKiB: 8192}});
});
