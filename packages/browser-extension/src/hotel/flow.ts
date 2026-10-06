import { performIhgAccount } from './providers/ihg/account.js';
import { performHiltonAccount } from './providers/hilton/account.js';
import { validHotelRequest, type HotelAccountRequest, type HotelOperationOutcome, type HotelProgress } from './protocol.js';
import type { HotelBrowserApi } from './runtime.js';
export async function performHotelAccount(request: HotelAccountRequest, api: HotelBrowserApi, signal: AbortSignal, notify: (event: HotelProgress) => void = () => { }): Promise<HotelOperationOutcome> {
    if (!validHotelRequest(request))
        return { result: { status: 'site-changed' }, cleanupComplete: true };
    return request.source === 'ihg' ? performIhgAccount(request, api, signal, notify) : performHiltonAccount(request, api, signal, notify);
}
