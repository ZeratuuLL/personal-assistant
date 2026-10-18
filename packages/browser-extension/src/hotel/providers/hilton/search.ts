import type { HiltonProfilePriceRequest } from './protocol.js';
export function hiltonBookingURL(code: string, q: HiltonProfilePriceRequest['query']): string {
    const url = new URL('https://www.hilton.com/en/book/reservation/rooms/');
    url.searchParams.set('ctyhocn', code);
    url.searchParams.set('arrivalDate', q.checkIn);
    url.searchParams.set('departureDate', q.checkOut);
    q.occupancy.forEach((r, i) => url.searchParams.set('room' + (i + 1) + 'NumAdults', String(r.adults)));
    url.searchParams.set('displayCurrency', q.currency);
    return url.href;
}
