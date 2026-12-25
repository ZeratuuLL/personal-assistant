/** Before a hotel's saved password is prepared: the form must not be one the browser itself could send in
 * an address (flight-harness submit-guard.ts, shared with the airlines). All three hotels' forms were POST
 * when read signed out on 2026-12-24, which passes at once and leaves them untouched; this holds if a form
 * ever changes. */
import {primitiveV12Capability} from '../../../browser-extension/src/primitives/wire.js';
import {preparedByPost, submitByPost, submitGuard, type SubmitMethod} from '../../../flight-harness/src/account/submit-guard.js';
import {HotelError} from '../errors.js';
import type {ChainSource} from '../sources.js';
import {currentPage} from './page-budget.js';
import {hotelTrace} from './trace.js';

/** The longest wait for the page's own handler, and what it leaves of the page step: reaching the step's
 * end would fail the search instead of handing over to the person. */
const readyMs = 10_000, keepMs = 3000;

/** Throws when the form is neither POST nor seen with the page's submit handler: nothing is filled or sent, no
 * saved attempt is spent, and the person signs in instead (recovery.ts). Else makes it POST where it is not;
 * `requirePreparedPost` takes the answer. */
export async function requireSafeSubmit(operation: {snapshot: {source: ChainSource}; offers(capability: string): boolean}, page: Parameters<typeof submitGuard>[0], targets: {password?: string; submit?: string}, signal: AbortSignal): Promise<SubmitMethod> {
    const source = operation.snapshot.source, until = Date.now() + Math.min(readyMs, (currentPage()?.left() ?? 0) - keepMs);
    const {proof, waitedMs} = await submitGuard(page, {password: targets.password!, submit: targets.submit!}, until, signal), refused = proof === 'none';
    hotelTrace({source, stage: 'sign-in', step: 'submit-guard', phase: 'point', outcome: refused ? 'refused' : 'completed', cause: refused ? 'submit-handler-not-ready' : proof, counts: {'wait-ms': waitedMs}});
    if (refused) throw new HotelError('CREDENTIAL_RECOVERY_UNAVAILABLE', 'submit-handler-not-ready');
    const method = await submitByPost(page, {field: targets.password!, submit: targets.submit!}, new Set(), operation.offers(primitiveV12Capability));
    hotelTrace({source, stage: 'sign-in', step: 'submit-method', phase: 'point', outcome: 'completed', cause: method});
    return method;
}
/** Throws, with the same end, when the form that `credential.prepare` registered is not one the browser would send by POST. */
export function requirePreparedPost(source: ChainSource, method: SubmitMethod, prepared: Parameters<typeof preparedByPost>[1]): void {
    if (preparedByPost(method, prepared)) return;
    hotelTrace({source, stage: 'sign-in', step: 'submit-method', phase: 'point', outcome: 'refused', cause: 'form-not-post'});
    throw new HotelError('CREDENTIAL_RECOVERY_UNAVAILABLE', 'form-not-post');
}
