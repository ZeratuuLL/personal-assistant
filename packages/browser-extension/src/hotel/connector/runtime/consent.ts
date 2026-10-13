/** R-compose `consent.request`: the 0.3 connect.html confirmation (account-consent.ts),
 * ported to the 1.0 wire. The connector opens its own extension page in a new tab,
 * answers only that exact page document, and returns the human's choice. The page
 * shows the provider only: the CLI's candidate stays a private-result handle, and
 * the human checks the signed-in account in the hotel tab. Closing the page declines. */
import {exactKeys} from '../../../protocol.js';
import type {HotelMessageListener} from '../../runtime.js';
import {LifecycleDeadline} from '../../tab-lifecycle-deadline.js';
import type {Params, Results} from '../contract.js';
import type {ExecutionContext} from '../transport/session.js';
import {ConnectorError, randomHex} from '../transport/wire.js';
import type {RuntimeApi} from './api.js';

export const consentPagePath = 'connect.html';

export async function requestConsent(api: RuntimeApi, params: Params<'consent.request'>, context: ExecutionContext): Promise<Results<'consent.request'>> {
    const deadline = new LifecycleDeadline(context.deadline, context.signal);
    const url = api.runtime.getURL(consentPagePath) + '?nonce=' + params.nonce;
    const window = (await deadline.call(() => api.windows.getAll({windowTypes: ['normal']}))).find(w => w.type === 'normal' && Number.isSafeInteger(w.id));
    if (!window) throw new ConnectorError('internal-error');
    let tabId: number | undefined, documentId: string | undefined, chosen = false, done = false;
    let choose: (decision: 'confirmed' | 'declined') => void = () => {};
    const choice = new Promise<'confirmed' | 'declined'>(resolve => { choose = resolve; });
    const listener: HotelMessageListener = (message, sender, reply) => {
        if (chosen || tabId === undefined || sender.id !== api.runtime.id || sender.tab?.id !== tabId || sender.url !== url ||
            sender.origin !== 'chrome-extension://' + api.runtime.id || sender.frameId !== 0 || !sender.documentId) return;
        if (exactKeys(message, ['type', 'nonce']) && message.type === 'hotel-confirmation-ready' && message.nonce === params.nonce) {
            if (documentId && documentId !== sender.documentId) return;
            documentId = sender.documentId;
            reply({source: params.provider});
            return;
        }
        if (documentId === sender.documentId && exactKeys(message, ['type', 'nonce', 'choice']) && message.type === 'hotel-confirmation-choice' &&
            message.nonce === params.nonce && (message.choice === 'connect' || message.choice === 'cancel')) {
            chosen = true;
            reply({accepted: true});
            choose(message.choice === 'connect' ? 'confirmed' : 'declined');
        }
    };
    api.runtime.onMessage.addListener(listener);
    try {
        const tab = await deadline.call(() => api.tabs.create({windowId: window.id!, url, active: false}));
        if (!Number.isSafeInteger(tab.id)) throw new ConnectorError('internal-error');
        tabId = tab.id!;
        await deadline.call(() => api.tabs.update(tabId!, {active: true}));
        await deadline.call(() => api.windows.update(window.id!, {focused: true}));
        const closed = (async (): Promise<'declined'> => {
            while (!done) {
                await deadline.pause(250);
                if (!await api.tabs.get(tabId!).then(() => true, () => false)) return 'declined';
            }
            return 'declined';
        })();
        void closed.catch(() => {});
        const decision = await deadline.call(() => Promise.race([choice, closed]));
        const consent = {kind: 'consent' as const, id: randomHex()};
        context.bindHandle({handle: consent, connected: true, quarantined: false});
        return {consent, nonce: params.nonce, decision};
    } finally {
        done = true;
        api.runtime.onMessage.removeListener(listener);
        if (tabId !== undefined) await api.tabs.remove(tabId).catch(() => {});
    }
}
