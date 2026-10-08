import { HotelError } from './errors.js';
import { validateOccupancy } from './request.js';
import { hotelCapabilities, loyaltyPrograms } from './sources.js';
import type { FeeInformation, HotelOffer, HotelOption, HotelQuery, PaymentCoverage, SearchCriteria } from './types.js';
export const budgetUnverifiedLine = (count: number) => String(count) + ' offer(s) excluded because their complete cash or points cost could not be verified against the supplied budgets; this is not proof of unavailability.';
export function offerEligibility(offer: HotelOffer, criteria: SearchCriteria): HotelOffer['eligibility'] {
    const cash = criteria.budgets?.cash, points = criteria.budgets?.points;
    if (offer.scope.unit === 'unverified' && (cash || points))
        return 'budget-unverified';
    // An irrelevant component contributes zero only when this native payment kind
    // actually establishes its absence. Reward fees are not assumed to be zero.
    const checks: {
        amount: number | undefined;
        min?: number;
        max?: number;
    }[] = [];
    if (cash)
        checks.push({ amount: offer.cash?.mandatoryCharges === 'verified' ? offer.cash.total : undefined, ...cash });
    if (points && offer.payment !== 'cash')
        checks.push({ amount: offer.points?.program === points.program && offer.scope.unit === 'all_rooms_stay' ? offer.points.amount : undefined, min: points.min, max: points.max });
    if (checks.some(check => check.amount === undefined))
        return 'budget-unverified';
    if (checks.some(check => check.max !== undefined && check.amount! > check.max))
        return 'over-budget';
    if (checks.some(check => check.min !== undefined && check.amount! < check.min))
        return 'under-budget';
    return 'eligible';
}
export function validateOffer(offer: HotelOffer, query: HotelQuery): void {
    const changed = () => { throw new HotelError('SITE_CHANGED', 'normalized-offer'); };
    if (offer && ['nativePrice', 'nativeTerms', 'publicPrice'].some(key => Object.hasOwn(offer, key)))
        changed();
    if (!offer ||
        !['cash', 'points', 'cash_points'].includes(offer.payment) ||
        !offer.id ||
        !offer.rateCode ||
        !offer.rateName ||
        !offer.productLabel ||
        !Number.isFinite(Date.parse(offer.capturedAt)) ||
        !Array.isArray(offer.rooms) ||
        !offer.rooms.length && offer.scope?.unit !== 'per_room_night' ||
        offer.rooms.some(room => !room.code ||
        !room.name ||
        !Number.isSafeInteger(room.quantity) ||
        room.quantity < 1))
        changed();
    try {
        validateOccupancy(offer.scope?.occupancy);
    }
    catch {
        changed();
    }
    if (!offer.cancellation ||
        typeof offer.cancellation !== 'object' ||
        offer.cancellation.refundable !== undefined && typeof offer.cancellation.refundable !== 'boolean' ||
        !['eligible', 'over-budget', 'under-budget', 'budget-unverified'].includes(offer.eligibility))
        changed();
    if (offer.payment === 'cash' && offer.points !== undefined || offer.payment !== 'cash_points' && offer.mixed !== undefined)
        changed();
    if (offer.cash) {
        const cash = offer.cash;
        if (!['included', 'excluded', 'unverified'].includes(cash.taxesIncluded) ||
            !['included', 'excluded', 'unverified'].includes(cash.feesIncluded) ||
            !['verified', 'unverified'].includes(cash.mandatoryCharges) ||
            !Array.isArray(cash.charges) ||
            !Array.isArray(cash.feeInformation))
            changed();
        for (const charge of cash.charges)
            if (!charge ||
                !['FEE', 'TAX', 'TAXES_AND_FEES'].includes(charge.kind) ||
                !charge.name ||
                !Array.isArray(charge.rules) ||
                ![true, false, 'unverified'].includes(charge.includedInStayTotal) ||
                charge.stayAmount !== undefined && (!Number.isFinite(charge.stayAmount) ||
                charge.stayAmount < 0))
                changed();
        for (const fee of [...cash.feeInformation, ...cash.charges.flatMap(charge => charge.rules)])
            if (!fee || typeof fee.name !== 'string' || !Array.isArray(fee.values) || fee.values.some(value => typeof value !== 'string'))
                changed();
    }
    if (offer.scope.checkIn !== query.checkIn ||
        offer.scope.checkOut !== query.checkOut ||
        JSON.stringify(offer.scope.occupancy) !== JSON.stringify(query.occupancy) ||
        !['all_rooms_stay', 'per_room_night', 'unverified'].includes(offer.scope.unit))
        changed();
    if (offer.scope.unit === 'all_rooms_stay' && offer.rooms.reduce((sum, room) => sum + room.quantity, 0) !== query.occupancy.length)
        changed();
    if (offer.payment === 'cash' && !offer.cash ||
        offer.payment === 'points' && !offer.points ||
        offer.payment === 'cash_points' && (!offer.cash ||
        !offer.points ||
        !offer.mixed?.mechanism ||
        !offer.mixed.cashRefundRules ||
        !offer.mixed.pointsRefundRules ||
        !['one-of-multiple', 'complete'].includes(offer.mixed.splitCoverage)))
        changed();
    if (offer.cash && (offer.cash.currency !== query.currency ||
        [offer.cash.amount, offer.cash.total].some(value => value !== undefined && (!Number.isFinite(value) ||
        value < 0)) ||
        offer.cash.total !== undefined && (offer.scope.unit !== 'all_rooms_stay' ||
        offer.cash.mandatoryCharges !== 'verified')))
        changed();
    if (offer.points && (offer.points.program !== loyaltyPrograms[query.source] || !Number.isSafeInteger(offer.points.amount) || offer.points.amount < 0))
        changed();
}
export function aggregatePaymentCoverage(query: HotelQuery, hotels: HotelOption[]): PaymentCoverage {
    const coverage = {} as PaymentCoverage;
    for (const payment of ['cash', 'points', 'cash_points'] as const) {
        const statuses = hotels.map(hotel => hotel.paymentCoverage[payment].status);
        const status = !query.payments.includes(payment) ? 'not-requested' : !hotelCapabilities[query.source].payments.includes(payment) ? 'unsupported' : statuses.includes('available') ? 'available' : statuses.includes('error') ? 'error' : statuses.length && statuses.every(status => status === 'checked-unavailable') ? 'checked-unavailable' : statuses.length && statuses.every(status => status === 'unsupported') ? 'unsupported' : 'unverified';
        const failureCount = hotels.reduce((sum, hotel) => sum + (hotel.paymentCoverage?.[payment].failureCount ?? (hotel.paymentCoverage?.[payment].status === 'error' ? 1 : 0)), 0);
        // A borrowed per-hotel detail names its hotel; it never describes the whole result.
        const source = hotels.find(hotel => hotel.paymentCoverage?.[payment].failureCount && hotel.paymentCoverage[payment].detail) ?? hotels.find(hotel => hotel.paymentCoverage?.[payment].detail);
        const detail = source ? `${source.name}: ${source.paymentCoverage![payment].detail}` : undefined;
        coverage[payment] = { status, failureCount: failureCount ||
            undefined, detail: failureCount && status === 'available' ? `Partial failure: ${failureCount} capture(s) failed; available quotes cover only successful reads. ${detail ?? ''}` : detail };
    }
    return coverage;
}
function objectiveAmount(offer: HotelOffer, query: HotelQuery): number {
    if (query.payments.length === 1 && query.payments[0] === 'points')
        return offer.payment === 'points' && offer.points?.program === loyaltyPrograms[query.source] && offer.scope.unit === 'all_rooms_stay' ? offer.points.amount : Infinity;
    // A mixed offer's smaller cash component is not cheaper than a cash-only stay.
    // Never compare points from another program or manufacture a conversion value.
    return query.payments.includes('cash') && offer.payment === 'cash' ? offer.cash?.total ?? Infinity : Infinity;
}
export function rankEligibleOffers(offers: HotelOffer[], query: HotelQuery): HotelOffer[] {
    return offers.filter(offer => offer.eligibility === 'eligible' && query.payments.includes(offer.payment))
        .sort((a, b) => objectiveAmount(a, query) - objectiveAmount(b, query));
}
export function projectOffers(offers: HotelOffer[], query: HotelQuery, roomLimit: number): HotelOffer[] {
    return projectRankedOffers(rankEligibleOffers(offers, query), roomLimit);
}
// Internal display selection receives the already ranked eligible offers.
export function projectRankedOffers(eligible: HotelOffer[], roomLimit: number): HotelOffer[] {
    // Keep each provider-quoted room selection intact. Rates for the same selection
    // remain independent alternatives; the projection neither joins nor splits them.
    const selection = (offer: HotelOffer) => JSON.stringify(offer.rooms.map(room => [room.code, room.quantity] as const).sort(([a], [b]) => a.localeCompare(b)));
    const selections = new Set([...new Set(eligible.map(selection))].slice(0, roomLimit));
    return eligible.filter(offer => selections.has(selection(offer)));
}
export function rankHotels(hotels: HotelOption[], query: HotelQuery): HotelOption[] {
    const price = (hotel: HotelOption) => Math.min(...rankEligibleOffers(hotel.offers, query).map(offer => objectiveAmount(offer, query)));
    return [...hotels].sort((a, b) => price(a) - price(b) || (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity) || a.name.localeCompare(b.name));
}
function feeKey(fee: FeeInformation): string {
    return JSON.stringify([fee.name, fee.description, fee.frequency, fee.unit, fee.computation, fee.values, fee.currency, fee.paidAtHotel]);
}
function renderFeeRule(fee: FeeInformation): string {
    return [fee.name, fee.description !== fee.name ? fee.description : undefined,
        fee.values.length ? `values: ${fee.values.join(', ')}${fee.currency ? ' ' + fee.currency : ''}` : fee.currency ? `currency: ${fee.currency}` : undefined,
        fee.frequency ? `frequency: ${fee.frequency}` : undefined, fee.unit ? `unit: ${fee.unit}` : undefined,
        fee.computation ? `calculation: ${fee.computation}` : undefined,
        fee.paidAtHotel === true ? 'paid at hotel' : fee.paidAtHotel === false ? 'not paid at hotel' : undefined].filter(Boolean).join('; ');
}
function renderMoney(amount: number, currency: string): string {
    const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
    return `${currency} ${amount.toFixed(digits)}`;
}
function renderOfferFees(offer: HotelOffer): string[] {
    const cash = offer.cash;
    if (!cash)
        return [];
    const lines: string[] = [], represented = new Set<string>();
    for (const charge of cash.charges.filter(charge => charge.kind === 'FEE' ||
        charge.kind === 'TAX' ||
        charge.kind === 'TAXES_AND_FEES' ||
        charge.rules.some(rule => /on fee/i.test(rule.description ?? '')))) {
        const amount = charge.stayAmount === undefined ? 'amount unverified' : `${renderMoney(charge.stayAmount, cash.currency)} per stay`;
        const inclusion = charge.includedInStayTotal === true ? (charge.kind === 'TAXES_AND_FEES' ? 'included in quoted after-tax stay amount; mandatory-charge completeness unverified' : 'already included in total') : charge.includedInStayTotal === false ?
            `excluded from provider stay amount${cash.total !== undefined ? '; included in displayed total' : ''}` : 'total inclusion unverified';
        lines.push(`${charge.kind === 'TAXES_AND_FEES' ? 'Source taxes-and-fees — ' : ''}${charge.name}: ${amount}; ${inclusion}.`);
        const rules = new Set<string>();
        for (const rule of charge.rules) {
            const key = feeKey(rule);
            represented.add(key);
            if (rules.has(key))
                continue;
            rules.add(key);
            lines.push('Rule: ' + renderFeeRule(rule));
        }
    }
    for (const fee of cash.feeInformation) {
        const key = feeKey(fee);
        if (represented.has(key))
            continue;
        represented.add(key);
        lines.push(`Hotel fee information${offer.payment === 'points' || offer.payment === 'cash_points' ? ' (reward applicability unverified)' : ''}: ${renderFeeRule(fee)}`);
    }
    return lines;
}
export function renderOffer(offer: HotelOffer, indent = '', includeMixedRules = true): string {
    const cashPurchase = offer.payment === 'cash_points' && offer.mixed?.cashPurchaseRefundable === false;
    const cashComponent = offer.payment === 'points' || offer.payment === 'cash_points';
    const nightlyModifier = ', from';
    const cash = cashPurchase && offer.cash?.amount !== undefined ? `${renderMoney(offer.cash.amount, offer.cash.currency)} cash purchase; additional reward-stay cash fees unverified` : offer.cash?.total !== undefined ? `${renderMoney(offer.cash.total, offer.cash.currency)} ${cashComponent ? 'cash component' : 'total'} with taxes/fees` : offer.cash?.amount !== undefined ? `${renderMoney(offer.cash.amount, offer.cash.currency)} ${offer.scope.unit === 'per_room_night' ? 'per room/night' + nightlyModifier + '; final stay total unverified' : offer.scope.unit === 'unverified' ? 'price unit unverified; final stay total unverified' : (cashComponent ? 'cash component ' : '') + 'as quoted; final total unverified'}` : offer.cash ? 'additional cash charges unverified' : '';
    const points = offer.points ? `${offer.points.amount.toLocaleString('en-US')} ${offer.points.program} points${offer.marriottRoomPoints ? ' for the stay (as displayed "' + offer.marriottRoomPoints.unitLabel + '"); additional cash taxes/fees unverified' : offer.scope.unit === 'unverified' ? ' (price unit unverified); stay total and additional cash fees unverified' : ''}` : '';
    const cancellation = offer.payment === 'cash_points' ? `reservation cancellation: ${offer.mixed?.reservationRefundable === true ? 'refundable subject to terms' : offer.mixed?.reservationRefundable === false ? 'non-refundable' : 'see provider terms'}${cashPurchase ? '; cash purchase non-refundable' : offer.cancellation.description ? '; ' + offer.cancellation.description : ''}` :
        offer.cancellation.refundable === true ? 'refundable' : offer.cancellation.refundable === false ? 'non-refundable' : 'cancellation unverified';
    const mixed = offer.mixed ? ' | ' + offer.productLabel + '; ' + offer.mixed.mechanism + '; ' + offer.mixed.splitCoverage + (includeMixedRules ? '; cash: ' + offer.mixed.cashRefundRules + '; points: ' + offer.mixed.pointsRefundRules : '; refund terms as above for this room/rate') : '';
    const summary = `${offer.rooms.length ? offer.rooms.map(room => room.quantity > 1 ? `${room.quantity} × ${room.name}` : room.name).join(' + ') : offer.productLabel} | ${offer.payment} | ${[points, cash].filter(Boolean).join(' + ')} | ${cancellation} | ${offer.rateName}${offer.cancellation.deadline ? ' | ' + ((offer.marriottRoomPrice ||
        offer.marriottRoomPoints) && hotelLocalCancellationLabel(offer.cancellation.deadline) ||
        'cancel by ' + offer.cancellation.deadline) : ''}${mixed}`;
    const reportedNightly: string[] = [];
    if (offer.scope.unit === 'all_rooms_stay' && offer.cash?.amount !== undefined && offer.cash.total === undefined && offer.cash.taxesIncluded === 'included' && !cashPurchase)
        reportedNightly.push('Quoted cash ' + (cashComponent ? 'component ' : '') + 'covers all requested rooms for the full stay and includes tax; additional hotel charges remain unverified.');
    if (offer.cancellation.description)
        reportedNightly.push('Cancellation policy: ' + offer.cancellation.description);
    if (offer.marriottRoomPrice) {
        reportedNightly.push('Displayed Marriott "Total Per Room" for the full stay; the provider states "' + offer.marriottRoomPrice.feeStatement + '". No tax or fee breakdown was shown.');
        reportedNightly.push(!offer.cancellation.deadline ? 'Cancellation terms were not captured for this rate; refundability and deadline unverified.' : hotelLocalTimedDeadline(offer.cancellation.deadline) ? 'Cancellation cutoff is in hotel local time as displayed; the UTC offset is not stated.' : 'Cancellation deadline is a date only as displayed; time of day and time zone are not stated.');
        reportedNightly.push(offer.marriottRoomPrice.audienceLabel + ' as displayed; rate audience and eligibility unverified.');
    }
    if (offer.marriottRoomPoints) {
        reportedNightly.push('Displayed Marriott points for the full stay of one room ("' + offer.marriottRoomPoints.unitLabel + '"), read in the site\'s points mode. Any additional cash taxes or fees for this reward stay are unverified; none are taken from the cash rates.');
        reportedNightly.push(offer.marriottRoomPoints.roomMatch === 'cash-room' ? 'Same room type as the cash room rates.' : 'A different room type from the cash room rates.');
        reportedNightly.push(offer.cancellation.deadline && hotelLocalTimedDeadline(offer.cancellation.deadline) ? 'Cancellation cutoff is in hotel local time as displayed; the UTC offset is not stated.' : 'Cancellation deadline is a date only as displayed; time of day and time zone are not stated.');
        reportedNightly.push(offer.marriottRoomPoints.audienceLabel + ' as displayed; award eligibility and availability at booking unverified.');
    }
    return [indent + summary, ...reportedNightly.map(line => indent + '  ' + line), ...renderOfferFees(offer).map(line => indent + '  ' + line)].join('\n');
}
// Repeated native splits share refund terms. Show those terms once per quoted
// room/rate while retaining each alternative's cash/refund description.
export function renderOffers(offers: HotelOffer[], indent = ''): string[] {
    const seen = new Set<string>();
    return offers.map(offer => {
        const key = offer.mixed ? JSON.stringify([offer.rooms, offer.rateCode, offer.mixed.cashRefundRules, offer.mixed.pointsRefundRules]) : undefined;
        const text = renderOffer(offer, indent, key === undefined || !seen.has(key));
        if (key !== undefined)
            seen.add(key);
        return text;
    });
}
export function hotelLocalDeadlineParts(deadline: string): {
    date: Date;
    hour: number | null;
    minute: number;
} | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:T([01]\d|2[0-3]):([0-5]\d))?$/.exec(deadline);
    if (!m)
        return null;
    const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== deadline.slice(0, 10))
        return null;
    return { date, hour: m[4] === undefined ? null : Number(m[4]), minute: Number(m[5] ?? '0') };
}
// "cancel by 2026-11-21" or "cancel before 2026-11-21 17:59 hotel time"; null if malformed.
export function hotelLocalCancellationLabel(deadline: string): string | null {
    const p = hotelLocalDeadlineParts(deadline);
    if (!p)
        return null;
    return p.hour === null ? 'cancel by ' + deadline : `cancel before ${deadline.replace('T', ' ')} hotel time`;
}
export const hotelLocalTimedDeadline = (deadline: string) => hotelLocalDeadlineParts(deadline)?.hour != null;
