// One synthetic Hilton stay and its search query (plain values; no page double).
export const stay = {code: 'SYNTHA1', checkIn: '2099-12-25', checkOut: '2099-12-26', adults: 1, currency: 'USD'};
export const query = {destination: 'Synthetic City', checkIn: stay.checkIn, checkOut: stay.checkOut, adults: 1, currency: 'USD', payments: ['cash' as const]} as any;
