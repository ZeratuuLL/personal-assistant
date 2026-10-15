import type {Handle, SubmissionStage} from '../contract.js';
import type {ExecutionContext} from '../transport/session.js';
import type {HotelPrimitives} from '../primitives/executor.js';
import {bounded, checkDeadline, pause} from '../primitives/common.js';
import {credentialRecipes, routeAllowed, type RouteClass} from '../security-registry.js';
import type {HotelBrowserApi} from '../../runtime.js';
import {hiltonCredentialPage, hiltonCredentialSubmit} from './hilton-page.js';
import {ihgCredentialPage} from './ihg-page.js';
import {marriottLoginControlsInjection, marriottRecoveryPage} from '../../providers/marriott/account-page.js';
import {validMarriottLoginControls} from '../../recovery-protocol.js';
import type {Secret} from './crypto.js';
import type {FixedSubmission} from './channel.js';
import {hiltonRecoveryObserver} from '../../providers/hilton/recovery-page.js';
import {ConnectorError, randomHex} from '../transport/wire.js';

/** Fixed code only, exact document IDs, same per-tab queue as public primitives.
 * Pending Chrome injections remain awaited so cancellation cannot release the
 * lease before an already dispatched page action reaches its absolute expiry. */
const samePage = (current: string | undefined, pinned: string): boolean => {
    try { const a = new URL(current ?? ''), b = new URL(pinned); return a.origin === b.origin && a.pathname === b.pathname; } catch { return false; }
};

export class HotelFixedSubmission implements FixedSubmission {
    lastStage: SubmissionStage | undefined;
    constructor(private readonly api: HotelBrowserApi, private readonly documents: Pick<HotelPrimitives, 'credentialDocument'>) {}
    async submit(document: Handle & {kind: 'document'}, secret: Secret, context: ExecutionContext): Promise<'submitted' | 'not-submitted' | 'unknown'> {
        this.lastStage = 'budget';
        const at = (stage: SubmissionStage) => { this.lastStage = stage; };
        try {
            return await this.documents.credentialDocument(document, context, async pin => {
                const recipe = credentialRecipes[context.provider];
                if (!recipe.routes.some(route => routeAllowed(route as RouteClass, pin.href))) throw new ConnectorError('unauthorized-origin');
                checkDeadline(context.deadline, context.signal);
                const permission = await bounded(this.api.permissions.contains({permissions: ['scripting'], origins: [new URL(pin.href).origin + '/*']}), context.deadline, context.signal);
                if (!permission) throw new ConnectorError('permission-required');
                let dispatched = false, hiltonFilled = false, hiltonObserver = false, marriottHold: string | undefined;
                const observationKey = randomHex();
                let why: SubmissionStage = 'inspect-changed';
                const inject = async <T>(world: 'MAIN' | 'ISOLATED', func: (...args: any[]) => T | Promise<T>, args: unknown[], onDispatch?: () => void): Promise<T> => {
                    why = 'inspect-deadline'; checkDeadline(context.deadline, context.signal);
                    why = 'inspect-tab'; const tab = await bounded(this.api.tabs.get(pin.tabId), context.deadline, context.signal);
                    // Observed live: Hilton's sign-in page rewrites its own query after load. The
                    // injection targets the exact pinned document; here the tab must still show the
                    // same origin and path with no navigation pending.
                    if (tab.pendingUrl) { why = 'inspect-pending'; throw new ConnectorError('document-changed'); }
                    if (!samePage(tab.url, pin.href)) { why = 'inspect-path'; throw new ConnectorError('document-changed'); }
                    checkDeadline(context.deadline, context.signal);
                    why = 'inspect-script';
                    // Marks the actual dispatch, after every tab and cancellation check.
                    onDispatch?.();
                    const rows = await this.api.scripting.executeScript({target: {tabId: pin.tabId, documentIds: [pin.chromeDocument]}, injectImmediately: true, world, func, args})
                        .catch((error: unknown) => { if (/no document with id/i.test(String((error as {message?: unknown})?.message ?? error))) why = 'inspect-no-document'; throw error; });
                    if (rows.length !== 1 || rows[0]?.documentId !== pin.chromeDocument) { why = 'inspect-rows'; throw new ConnectorError('document-changed'); }
                    if (rows[0].result === undefined) { why = 'inspect-result'; throw new ConnectorError('document-changed'); }
                    checkDeadline(context.deadline, context.signal);
                    return rows[0].result;
                };
                try {
                    if (context.provider === 'hilton') {
                        // Keep the existing independent readiness/submission/
                        // observation allowances before filling either field.
                        if (context.deadline - Date.now() < 17000) return 'not-submitted';
                        at('inspect');
                        let inspected: string;
                        try { inspected = await inject('ISOLATED', hiltonCredentialPage, ['inspect', null, context.deadline]); }
                        catch (error) { at(why); throw error; }
                        if (inspected !== 'ready') { at(inspected === 'challenge' ? 'inspect-challenge' : inspected === 'access-denied' ? 'inspect-access-denied' : 'inspect-unknown-page'); return 'not-submitted'; }
                        at('observer');
                        if (await inject('MAIN', hiltonRecoveryObserver, ['install', observationKey]) !== 'installed') return 'not-submitted';
                        hiltonObserver = true;
                        if (context.deadline - Date.now() < 17000) return 'not-submitted';
                        hiltonFilled = true; at('fill');
                        if (await inject('ISOLATED', hiltonCredentialPage, ['fill', {...secret}, context.deadline]) !== 'filled') return 'not-submitted';
                        // Preserve bounded read-only readiness waiting for React's
                        // existing combined form. Never add an identifier-only flow.
                        at('readiness');
                        const readyEnd = Math.min(context.deadline, Date.now() + 2000);
                        for (;;) {
                            if (Date.now() >= readyEnd) return 'not-submitted';
                            const readiness = await inject<string>('MAIN', hiltonCredentialSubmit, ['check', context.deadline]);
                            if (Date.now() >= readyEnd) return 'not-submitted';
                            if (readiness === 'ready') break;
                            if (readiness !== 'handler-pending') return 'not-submitted';
                            await pause(200, readyEnd, context.signal);
                        }
                        dispatched = true; at('submit');
                        const state = await inject('MAIN', hiltonCredentialSubmit, ['submit', context.deadline]);
                        at('observe');
                        // Preserve the existing fixed login observation; its
                        // account interpretation is deliberately not exported.
                        const observationEnd = Math.min(context.deadline, Date.now() + 12000);
                        while (await inject('MAIN', hiltonRecoveryObserver, ['read', observationKey]) === 'pending' && Date.now() + 200 < observationEnd) {
                            await pause(200, observationEnd, context.signal);
                        }
                        at('done');
                        return state === 'submit-dispatched' ? 'submitted' : state === 'native-invalid' || state === 'submit-not-reached' ? 'not-submitted' : 'unknown';
                    }
                    // Marriott's same-button enable wait remains 1500ms within
                    // one absolute <=3500ms expiry, checked by page code before
                    // each write and click. A delayed injection never renews it.
                    if (context.provider === 'marriott') {
                        const expiry = Math.min(context.deadline, Date.now() + 3500);
                        // N4: the same fill, then the MAIN-world pre-click control read, then
                        // at most one click, all within that one expiry. The fill is held in
                        // the ISOLATED world under a fresh key and cleared unless dispatched.
                        // Cancellation guarantee (an executeScript boundary): there is never a click
                        // after the expiry, and none when cancellation is observed before the submit
                        // injection is dispatched (the abort is rechecked immediately before
                        // executeScript). A cancellation racing an already dispatched submit cannot
                        // stop that page call: it may click once and is reported `unknown`, which
                        // keeps the suppression marker and grants no replay.
                        marriottHold = randomHex();
                        at('fill');
                        if (await inject('ISOLATED', marriottRecoveryPage, [pin.href, 'fill', {...secret}, expiry, marriottHold]) !== 'filled') return 'not-submitted';
                        at('readiness');
                        // A confirmed controlled-value mismatch (the site did not register the
                        // fill) prevents the click; absent internals (`unknown`) do not. The read
                        // is repeated briefly for a delayed registration, never past the expiry.
                        const controls = marriottLoginControlsInjection(pin.href);
                        for (;;) {
                            const read = await inject(controls.world, controls.func, controls.args);
                            if (!validMarriottLoginControls(read)) return 'not-submitted';
                            if (read.usernameValue !== 'different' && read.passwordValue !== 'different') break;
                            if (Date.now() + 200 >= expiry) return 'not-submitted';
                            await pause(100, expiry, context.signal);
                        }
                        // Dispatched only once executeScript is really called: a tab check or
                        // cancellation refusing before that leaves the hold for the credential-free clear.
                        const state = await inject('ISOLATED', marriottRecoveryPage, [pin.href, 'submit', {...secret}, expiry, marriottHold], () => { dispatched = true; at('submit'); });
                        // The receipt ends at the connector's own last phase; the post-click
                        // observation is the CLI's, after the receipt.
                        at('done');
                        return state === 'submitted' ? 'submitted' : state === 'unknown-page' ? 'unknown' : 'not-submitted';
                    }
                    const expiry = context.deadline;
                    dispatched = true;
                    at('submit');
                    const state = await inject('MAIN', ihgCredentialPage, [pin.href, 'fill-submit', {...secret}, expiry]);
                    at('done');
                    return state === 'submitted' ? 'submitted' : state === 'submission-unknown' || state === 'unknown-page' ? 'unknown' : 'not-submitted';
                } catch { this.lastStage = this.lastStage === 'budget' ? 'error' : this.lastStage; return dispatched ? 'unknown' : 'not-submitted'; }
                finally {
                    if (context.provider === 'hilton' && hiltonObserver) {
                        // Cleanup contains no credential payload, and shares the
                        // exact document target. It may clear after expiry, never
                        // fill or click. Await Chrome settlement before releasing.
                        try { await this.api.scripting.executeScript({target: {tabId: pin.tabId, documentIds: [pin.chromeDocument]}, injectImmediately: true, world: 'MAIN', func: hiltonRecoveryObserver, args: ['stop', observationKey]}); } catch {}
                        if (hiltonFilled && !dispatched) try { await this.api.scripting.executeScript({target: {tabId: pin.tabId, documentIds: [pin.chromeDocument]}, injectImmediately: true, world: 'ISOLATED', func: hiltonCredentialPage, args: ['clear', null, context.deadline]}); } catch {}
                    }
                    // A held Marriott fill that was not dispatched is cleared (no credential,
                    // no click), even after the expiry and on cancellation.
                    if (marriottHold && !dispatched) try { await this.api.scripting.executeScript({target: {tabId: pin.tabId, documentIds: [pin.chromeDocument]}, injectImmediately: true, world: 'ISOLATED', func: marriottRecoveryPage, args: [pin.href, 'clear', null, 0, marriottHold]}); } catch {}
                }
            });
        } finally { secret.username = ''; secret.password = ''; }
    }
}
