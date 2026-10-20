import { exactKeys } from '../../../../browser-extension/src/protocol.js';
import { HotelError } from '../../errors.js';
import { validatePriceEvidence } from '../../result.js';
import { loyaltyPrograms } from '../../sources.js';
import type { HotelAccountProvenance, HotelOffer, HotelPriceEvidence, HotelQuery, HotelResult } from '../../types.js';
import { validMarriottOfferEvidence } from './offer-evidence.js';
import { marriottCancellationDeadline, marriottCardRateLimit, marriottPolicyCancellation, marriottRestrictedRateTitle, marriottRoomCode } from './room-offers.js';
import { marriottRoomCardLimit } from './room-rows.js';
/** A live card rate's cancellation: none captured, or exactly what its displayed description reads as;
 * a prepay / non-refundable rate (by its title or description) is non-refundable with a description. */
function validCardCancellation(offer: HotelOffer, query: HotelQuery): boolean {
    const cancel = offer.cancellation, evidence = offer.providerEvidence as {rateDescription?: string | null} | undefined;
    const restricted = marriottRestrictedRateTitle(offer.rateName ?? '') || marriottRestrictedRateTitle(evidence?.rateDescription ?? '');
    if (restricted) return exactKeys(cancel, ['refundable', 'description']) && cancel.refundable === false && typeof cancel.description === 'string' && cancel.description.length > 0 && cancel.description.length <= 240;
    if (Object.keys(cancel ?? {}).length === 0) return true;
    return typeof cancel.description === 'string' && cancel.description.length > 0 && cancel.description.length <= 240 && JSON.stringify(marriottPolicyCancellation(cancel.description, query.checkIn)) === JSON.stringify(cancel);
}
// Shared room identity and cancellation contract. Price/payment evidence below
// is still validated independently at publication, including account attestation.
function validRoomEnvelope(offer: HotelOffer, query: HotelQuery, cancellationRequired:boolean, everyRate = false): boolean {
    const room = query.occupancy[0], booked = offer.rooms?.[0], cancel = offer.cancellation;
    return query.source === 'marriott' && query.currency === 'USD' && query.occupancy.length === 1 && !!room &&
        Number.isInteger(room.adults) && room.adults >= 1 && room.adults <= 3 && room.childAges.length === 0 &&
        Array.isArray(offer.rooms) && offer.rooms.length === 1 && exactKeys(booked, ['code', 'name', 'quantity']) && booked.quantity === 1 &&
        typeof booked.name === 'string' && !!booked.name && booked.name.length <= 160 && booked.code === marriottRoomCode(booked.name) &&
        typeof offer.rateName === 'string' && !!offer.rateName && offer.rateName.length <= 200 && (everyRate || !marriottRestrictedRateTitle(offer.rateName)) &&
        ((!cancellationRequired && exactKeys(cancel, [])) || exactKeys(cancel, ['refundable', 'description', 'deadline']) && cancel.refundable === true && typeof cancel.deadline === 'string' &&
        cancel.deadline.slice(0, 10) <= query.checkIn && typeof cancel.description === 'string' && marriottCancellationDeadline(cancel.description) === cancel.deadline);
}
export function validateMarriottOffer(offer: HotelOffer, query: HotelQuery): void {
    const changed = () => { throw new HotelError('SITE_CHANGED', 'normalized-offer'); };
    if (offer && !validMarriottOfferEvidence(offer))
        changed();
    const roomPrice = offer?.providerEvidence?.kind==='room-rate-total'?offer.providerEvidence:undefined;
    if (roomPrice !== undefined) {
        // One Marriott room, 1-3 adults, USD: the displayed stay total under the provider's
        // own all-fees statement; cancellation is either explicitly unknown or a validated free-cancellation line.
        // Nothing else.
        const cash = offer.cash;
        const cents = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 100000 && Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;
        if (!validRoomEnvelope(offer, query, false) ||
            !exactKeys(roomPrice, ['kind','totalLabel', 'feeStatement', 'audienceLabel']) ||
                roomPrice.kind !== 'room-rate-total' ||
                roomPrice.totalLabel !== 'Total Per Room' ||
                roomPrice.feeStatement !== 'Taxes and all fees included' ||
                !['Member Rate', 'Non-Member Rate'].includes(roomPrice.audienceLabel) ||
            offer.payment !== 'cash' ||
                offer.points ||
                offer.mixed ||
                offer.productLabel !== `Room rate (${roomPrice.audienceLabel})` ||
                offer.scope?.unit !== 'all_rooms_stay' ||
            !exactKeys(cash, ['currency', 'amount', 'total', 'taxesIncluded', 'feesIncluded', 'mandatoryCharges', 'charges', 'feeInformation']) ||
                cash.currency !== 'USD' ||
                !cents(cash.amount) ||
                cash.total !== cash.amount ||
                cash.taxesIncluded !== 'included' ||
                cash.feesIncluded !== 'included' ||
                cash.mandatoryCharges !== 'verified' ||
                !Array.isArray(cash.charges) ||
                cash.charges.length ||
                !Array.isArray(cash.feeInformation) ||
                cash.feeInformation.length)
            changed();
    }
    const roomCard = offer?.providerEvidence?.kind==='room-card-total'?offer.providerEvidence:undefined;
    if (roomCard !== undefined) {
        // One Marriott room, 1-3 adults, USD (live room cards): one rate's displayed "Total Per Room",
        // or the card's own from-price total. Taxes and fees count as included only under the proven
        // checked "Show with taxes and fees" control; no cancellation terms are claimed.
        const cash = offer.cash, shown = roomCard.taxes === 'shown-with-taxes-and-fees';
        const cents = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 100000 && Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;
        if (!validRoomEnvelope({...offer, cancellation: {}}, query, false, true) || !validCardCancellation(offer, query) || roomCard.quote === 'from-price' && !exactKeys(offer.cancellation, []) ||
            offer.payment !== 'cash' || offer.points || offer.mixed || offer.scope?.unit !== 'all_rooms_stay' ||
            offer.productLabel !== (roomCard.quote === 'rate' ? `Room rate (${roomCard.audienceLabel})` : 'Room from-price (Total Per Room)') ||
            roomCard.quote === 'from-price' && offer.rateName !== 'Rates from' ||
            !exactKeys(cash, ['currency', 'amount', ...shown ? ['total'] : [], 'taxesIncluded', 'feesIncluded', 'mandatoryCharges', 'charges', 'feeInformation']) ||
                cash.currency !== 'USD' || !cents(cash.amount) || shown && cash.total !== cash.amount ||
                cash.taxesIncluded !== (shown ? 'included' : 'unverified') || cash.feesIncluded !== (shown ? 'included' : 'unverified') ||
                cash.mandatoryCharges !== (shown ? 'verified' : 'unverified') || !Array.isArray(cash.charges) || cash.charges.length || !Array.isArray(cash.feeInformation) || cash.feeInformation.length)
            changed();
    }
    const roomPoints = offer?.providerEvidence?.kind==='reward-room-points'?offer.providerEvidence:undefined;
    if (roomPoints !== undefined) {
        // One Marriott room, 1-3 adults: the displayed "Points / Stay" of one reward room with its
        // dated or hotel-local timed free-cancellation line. No cash part at all: additional cash
        // taxes and fees stay unverified and are never taken from a cash rate.
        if (!validRoomEnvelope(offer, query, true) ||
            !exactKeys(roomPoints, ['kind','unitLabel', 'audienceLabel', 'roomMatch']) ||
                roomPoints.kind !== 'reward-room-points' ||
                roomPoints.unitLabel !== 'Points / Stay' ||
                roomPoints.audienceLabel !== 'Member Rate' ||
                !['cash-room', 'other-room'].includes(roomPoints.roomMatch) ||
            offer.payment !== 'points' ||
                offer.cash !== undefined ||
                offer.mixed ||
                offer.providerEvidence?.kind==='room-rate-total' ||
                offer.productLabel !== `Reward room rate (${roomPoints.audienceLabel})` ||
                offer.scope?.unit !== 'all_rooms_stay' ||
            !exactKeys(offer.points, ['program', 'amount']) ||
                offer.points.program !== loyaltyPrograms.marriott ||
                !Number.isSafeInteger(offer.points.amount) ||
                offer.points.amount < 1 ||
                offer.points.amount > 10000000)
            changed();
    }
    const cardPoints = offer?.providerEvidence?.kind==='reward-card-points'?offer.providerEvidence:undefined;
    if (cardPoints !== undefined) {
        // One Marriott room, 1-3 adults: one live card rate's displayed stay points read in the site's
        // points mode, its cancellation as its Rate Details read it. No cash part at all.
        if (!validRoomEnvelope({...offer, cancellation: {}}, query, false, true) || !validCardCancellation(offer, query) ||
            offer.payment !== 'points' || offer.cash !== undefined || offer.mixed ||
            offer.productLabel !== 'Reward room rate (points mode)' || offer.scope?.unit !== 'all_rooms_stay' ||
            !exactKeys(offer.points, ['program', 'amount']) || offer.points.program !== loyaltyPrograms.marriott ||
            !Number.isSafeInteger(offer.points.amount) || offer.points.amount < 1 || offer.points.amount > 10000000)
            changed();
    }
    const publicScope = 'per_room_night';
    const publicSource = query.source === 'marriott' && offer?.productLabel === 'Public nightly-from cash';
    const publicNightly = publicSource &&
        offer?.payment === 'cash' &&
        offer.scope?.unit === publicScope &&
        offer.cash?.currency === 'USD' &&
        Number.isFinite(offer.cash.amount) &&
        offer.cash.amount! > 0 &&
        offer.cash.total === undefined &&
        offer.cash.taxesIncluded === 'unverified' &&
        offer.cash.feesIncluded === 'unverified' &&
        offer.cash.mandatoryCharges === 'unverified' &&
        Array.isArray(offer.cash.charges) &&
        offer.cash.charges.length === 0 &&
        Array.isArray(offer.cash.feeInformation) &&
        offer.cash.feeInformation.length === 0 &&
        Object.keys(offer.cancellation ?? {}).length === 0;
    // Marriott displayed points: one room, per night only when the label says so,
    // otherwise unverified; never a stay total, cash part or room selection.
    if (offer?.productLabel === 'Displayed points')
        changed();
    if (!roomPrice && !roomCard && !roomPoints && !cardPoints && !publicNightly)
        changed();
}
export function validateMarriottEvidence(result: HotelPriceEvidence, query: HotelQuery): void {
    if (Object.hasOwn(result, 'accountProvenance') && !validHotelAccountAttestation(result, query))
        throw new HotelError('SITE_CHANGED', 'hotel-account-attestation');
    for (const hotel of result.hotels) {
        const offers = hotel.offers;
        if (hotel.brand !== '' || hotel.currency !== 'USD')
            throw new HotelError('SITE_CHANGED', 'hotel-result');
        if (!offers.length) {
            const requestedUnverified=query.payments.every(payment=>hotel.paymentCoverage[payment].status==='unverified');
            if(!requestedUnverified||hotel.paymentCoverage.cash_points.status!=='not-requested'||hotel.roomLink!==undefined||!hotel.roomsCoverage?.startsWith('Selected within the distance boundary;'))
                throw new HotelError('SITE_CHANGED','hotel-result');
            continue;
        }
        // One nightly headline is separate from room cash and reward stays. A detailed hotel lists one
        // room per payment (the room-rate list) or, from the live room cards, every room type it shows
        // with every rate each lists (one room per offer, bounded per room and per page).
        const room = offers.filter(offer => offer.providerEvidence?.kind==='room-rate-total' || offer.providerEvidence?.kind==='room-card-total');
        const reward = offers.filter(offer => offer.providerEvidence?.kind==='reward-room-points' || offer.providerEvidence?.kind==='reward-card-points');
        const cards = offers.filter(offer => offer.providerEvidence === undefined);
        const cardKind = (offer: HotelOffer) => offer.providerEvidence?.kind === 'room-card-total' || offer.providerEvidence?.kind === 'reward-card-points';
        const perRoom = (list: HotelOffer[]) => { const counts = new Map<string, number>(); for (const offer of list) counts.set(JSON.stringify(offer.rooms), (counts.get(JSON.stringify(offer.rooms)) ?? 0) + 1); return counts; };
        const invalidGroup = (list: HotelOffer[], payment: 'cash' | 'points') => (list.every(cardKind)
            ? perRoom(list).size > marriottRoomCardLimit || [...perRoom(list).values()].some(count => count > marriottCardRateLimit + 1)
            : list.length > 12 || perRoom(list).size !== 1) ||
            list.some(offer => offer.payment !== payment ||
            offer.scope.unit !== 'all_rooms_stay');
        if ((room.length || reward.length) && (
            room.length && invalidGroup(room, 'cash') ||
            reward.length && invalidGroup(reward, 'points') ||
            room.some(offer => offer.providerEvidence?.kind==='reward-room-points')))
            throw new HotelError('SITE_CHANGED', 'hotel-result');
        if (cards.length > 1 || cards.some(offer => offer.payment !== 'cash' || offer.scope.unit !== 'per_room_night'))
            throw new HotelError('SITE_CHANGED', 'hotel-result');
        for (const offer of offers)
            validateMarriottOffer(offer, query);
    }
    if (result.cached || 'captures' in result.scan && result.scan.captures !== undefined)
        throw new HotelError('SITE_CHANGED', 'hotel-capture-counts');
}
const resultKeys = new Set(['version', 'accountContext', 'accountProvenance', 'query', 'criteria', 'resolvedDestination', 'capturedAt', 'hotels', 'notes', 'cached', 'scan', 'paymentCoverage']);
function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
    return record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
function isoTime(value: unknown): number | undefined {
    if (typeof value !== 'string')
        return;
    const time = Date.parse(value);
    if (Number.isFinite(time) && new Date(time).toISOString() === value)
        return time;
}
function profile(value: unknown): value is string { return typeof value === 'string' && /^[a-z0-9_-]{1,32}$/.test(value); }
// This validates the account boundary, not the independent provider offer/query
// contract. Callers still validate the complete result before returning prices.
export function validHotelAccountAttestation(result: unknown, query: HotelQuery): boolean {
    if (!record(result) ||
        Object.keys(result).some(key => !resultKeys.has(key)) ||
        result.version !== 9 ||
        result.accountContext !== 'session-verified' ||
        result.cached !== false)
        return false;
    if (!query ||
        !['marriott'].includes(query.source) ||
        !profile(query.profile) ||
        !record(result.query) ||
        result.query.source !== query.source ||
        result.query.profile !== query.profile)
        return false;
    const provenance = result.accountProvenance;
    if (!exact(provenance, ['method', 'source', 'profile', 'transport', 'provedBefore', 'provedAfter']) ||
        provenance.method !== 'same-source-session-proof' ||
        provenance.source !== query.source ||
        provenance.profile !== query.profile ||
        !exact(provenance.transport, ['source', 'profile']) ||
        provenance.transport.source !== 'hilton' ||
        !profile(provenance.transport.profile))
        return false;
    const before = isoTime(provenance.provedBefore), after = isoTime(provenance.provedAfter);
    if (before === undefined ||
        after === undefined ||
        before > after)
        return false;
    const captured = (value: unknown) => { const time = isoTime(value); return time !== undefined && time >= before && time <= after; };
    if (!captured(result.capturedAt) || !Array.isArray(result.hotels))
        return false;
    for (const hotel of result.hotels) {
        if (!record(hotel) || !Array.isArray(hotel.offers) || hotel.offers.length > 0 && !Object.hasOwn(hotel, 'roomsCapturedAt') || Object.hasOwn(hotel, 'roomsCapturedAt') && !captured(hotel.roomsCapturedAt))
            return false;
        for (const offer of hotel.offers) {
            if (!record(offer) || !captured(offer.capturedAt))
                return false;
            if (Object.hasOwn(offer, 'nativePrice') && (!record(offer.nativePrice) || offer.nativePrice.rateAudience !== 'unverified'))
                return false;
        }
    }
    // No provider emits scan captures; reject the retired shape rather than
    // treating its timestamps as an alternative account-proof source.
    if (!record(result.scan) || Object.hasOwn(result.scan, 'captures'))
        return false;
    return true;
}
function accountAttestationError(): HotelError {
    const error = new HotelError('SITE_CHANGED', 'hotel-account-attestation');
    error.message = 'The result did not match the completed account-proof window. No prices are released; inspect the account-attestation diagnostic.';
    return error;
}
// Only the connector's completed before/after proof may supply provenance.
// Pure price normalization has no account or public-result fields.
export function attestHotelResult(raw: HotelPriceEvidence, provenance: HotelAccountProvenance): HotelResult & {
    accountProvenance: HotelAccountProvenance;
} {
    if (!raw ||
        raw.cached !== false ||
        Object.keys(raw).some(key => !resultKeys.has(key)) ||
        Object.hasOwn(raw, 'rateAudience') ||
        Object.hasOwn(raw, 'version') ||
        Object.hasOwn(raw, 'accountContext') ||
        Object.hasOwn(raw, 'accountProvenance') ||
        !Array.isArray(raw.notes))
        throw accountAttestationError();
    validatePriceEvidence(raw, raw.query);
    validateMarriottEvidence(raw, raw.query);
    const result: HotelResult & {
        accountProvenance: HotelAccountProvenance;
    } = { ...structuredClone(raw), version: 9, accountContext: 'session-verified', accountProvenance: structuredClone(provenance) };
    if (!validHotelAccountAttestation(result, raw.query))
        throw accountAttestationError();
    result.notes.push({code:'account-proof',detail:`Profile ${provenance.profile}: session verified before and after retrieval; member/public rate audience unverified.`});
    return result;
}
