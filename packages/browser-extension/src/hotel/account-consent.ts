import { exactKeys } from '../protocol.js';
import { HotelFlowError, hotelBounded, hotelPause, type HotelBrowserApi, type HotelMessageListener } from './runtime.js';
import type { HotelAccountRequest, HotelProgress } from './protocol.js';
interface AccountConsentTabs {
    readonly api: HotelBrowserApi;
    readonly signal: AbortSignal;
    open(kind: 'confirmation', nonce: string): Promise<number>;
    confirmation(id: number, nonce: string): Promise<void>;
}
export async function confirmed(request: Extract<HotelAccountRequest, {
    action: 'attach';
}>, identity: string, tabs: AccountConsentTabs, deadline: number, notify: (event: HotelProgress) => void): Promise<boolean> {
    const id = await tabs.open('confirmation', request.nonce);
    const url = tabs.api.runtime.getURL('connect.html') + '?nonce=' + request.nonce;
    let documentId: string | undefined;
    let resolveChoice: (choice: boolean) => void = () => { };
    const choice = new Promise<boolean>(resolve => { resolveChoice = resolve; });
    let chosen = false;
    const listener: HotelMessageListener = (message, sender, reply) => {
        if (chosen || tabs.signal.aborted || sender.id !== tabs.api.runtime.id || sender.tab?.id !== id || sender.url !== url || sender.origin !== 'chrome-extension://' + tabs.api.runtime.id || sender.frameId !== 0 || !sender.documentId)
            return;
        if (exactKeys(message, ['type', 'nonce']) && message.type === 'hotel-confirmation-ready' && message.nonce === request.nonce) {
            if (documentId && documentId !== sender.documentId)
                return;
            documentId = sender.documentId;
            reply({ source: request.source, profile: request.profile, member: '•••• ' + (request.source === 'ihg' ? identity.replace(/[^a-zA-Z0-9_-]/g, '•').slice(-4).padStart(4, '•') : identity.slice(-4)) });
            return;
        }
        if (documentId === sender.documentId && exactKeys(message, ['type', 'nonce', 'choice']) && message.type === 'hotel-confirmation-choice' && message.nonce === request.nonce && (message.choice === 'connect' || message.choice === 'cancel')) {
            chosen = true;
            reply({ accepted: true });
            resolveChoice(message.choice === 'connect');
        }
    };
    tabs.api.runtime.onMessage.addListener(listener);
    const watching = new AbortController();
    const closed = (async () => {
        while (!watching.signal.aborted) {
            await hotelPause(250, watching.signal);
            if (!await tabs.api.tabs.get(id).catch(() => undefined))
                throw new HotelFlowError('cancelled');
        }
        throw new HotelFlowError('cancelled');
    })();
    // Observe rejection even if navigation fails before the race is installed.
    void closed.catch(() => { });
    try {
        await tabs.confirmation(id, request.nonce);
        notify('account-confirmation');
        return await hotelBounded(Promise.race([choice, closed]), deadline - Date.now(), tabs.signal);
    }
    finally {
        watching.abort();
        tabs.api.runtime.onMessage.removeListener(listener);
    }
}
