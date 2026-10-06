import { exactKeys } from '../../../../browser-extension/src/protocol.js';
import { HotelError } from '../../errors.js';
import { validatePriceEvidence } from '../../result.js';
import { loyaltyPrograms } from '../../sources.js';
import type { HotelAccountProvenance, HotelOffer, HotelPriceEvidence, HotelQuery, HotelResult } from '../../types.js';
import { marriottCancellationText, marriottRestrictedRateTitle, marriottRoomCode } from './room-offers.js';
export function validateMarriottOffer(offer: HotelOffer, query: HotelQuery): void {
    const changed = () => { throw new HotelError('SITE_CHANGED', 'normalized-offer'); };
    const quantity = query.occupancy.length;
    if (offer?.nativePrice || offer?.nativeTerms || offer?.publicPrice)
        changed();
    const roomPrice = offer?.marriottRoomPrice;
    if (roomPrice !== undefined) {
        // One Marriott room, 1-3 adults, USD: the displayed stay total under the provider's
        // own all-fees statement, with its dated or hotel-local timed free-cancellation line.
        // Nothing else.
        const room = query.occupancy[0], cash = offer.cash, cancel = offer.cancellation, booked = offer.rooms?.[0];
        const cents = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 100000 && Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;
        if (query.source !== 'marriott' ||
            query.currency !== 'USD' ||
            quantity !== 1 ||
            !room ||
            !Number.isInteger(room.adults) ||
            room.adults < 1 ||
            room.adults > 3 ||
            room.childAges.length ||
            !exactKeys(roomPrice, ['source', 'surface', 'totalLabel', 'feeStatement', 'audienceLabel']) ||
                roomPrice.source !== 'marriott' ||
                roomPrice.surface !== 'room-rate-list' ||
                roomPrice.totalLabel !== 'Total Per Room' ||
                roomPrice.feeStatement !== 'Taxes and all fees included' ||
                !['Member Rate', 'Non-Member Rate'].includes(roomPrice.audienceLabel) ||
            offer.payment !== 'cash' ||
                offer.points ||
                offer.mixed ||
                offer.nativePrice ||
                offer.nativeTerms ||
                offer.publicPrice ||
                offer.productLabel !== `Room rate (${roomPrice.audienceLabel})` ||
                offer.scope?.unit !== 'all_rooms_stay' ||
            !Array.isArray(offer.rooms) ||
                offer.rooms.length !== 1 ||
                !exactKeys(booked, ['code', 'name', 'quantity']) ||
                booked.quantity !== 1 ||
                typeof booked.name !== 'string' ||
                !booked.name ||
                booked.name.length > 160 ||
                booked.code !== marriottRoomCode(booked.name) ||
                typeof offer.rateName !== 'string' ||
                !offer.rateName ||
                offer.rateName.length > 160 ||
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
                cash.feeInformation.length ||
            marriottRestrictedRateTitle(offer.rateName) ||
            !exactKeys(cancel, ['refundable', 'description', 'deadline']) ||
                cancel.refundable !== true ||
                typeof cancel.deadline !== 'string' ||
                cancel.deadline.slice(0, 10) > query.checkIn ||
                marriottCancellationText(cancel.deadline) !== cancel.description)
            changed();
    }
    const roomPoints = offer?.marriottRoomPoints;
    if (roomPoints !== undefined) {
        // One Marriott room, 1-3 adults: the displayed "Points / Stay" of one reward room with its
        // dated or hotel-local timed free-cancellation line. No cash part at all: additional cash
        // taxes and fees stay unverified and are never taken from a cash rate.
        const room = query.occupancy[0], cancel = offer.cancellation, booked = offer.rooms?.[0];
        if (query.source !== 'marriott' ||
            query.currency !== 'USD' ||
            quantity !== 1 ||
            !room ||
            !Number.isInteger(room.adults) ||
            room.adults < 1 ||
            room.adults > 3 ||
            room.childAges.length ||
            !exactKeys(roomPoints, ['source', 'surface', 'unitLabel', 'audienceLabel', 'roomMatch']) ||
                roomPoints.source !== 'marriott' ||
                roomPoints.surface !== 'room-rate-list' ||
                roomPoints.unitLabel !== 'Points / Stay' ||
                roomPoints.audienceLabel !== 'Member Rate' ||
                !['cash-room', 'other-room'].includes(roomPoints.roomMatch) ||
            offer.payment !== 'points' ||
                offer.cash !== undefined ||
                offer.mixed ||
                offer.marriottRoomPrice ||
                offer.nativePrice ||
                offer.nativeTerms ||
                offer.publicPrice ||
                offer.productLabel !== `Reward room rate (${roomPoints.audienceLabel})` ||
                offer.scope?.unit !== 'all_rooms_stay' ||
            !exactKeys(offer.points, ['program', 'amount']) ||
                offer.points.program !== loyaltyPrograms.marriott ||
                !Number.isSafeInteger(offer.points.amount) ||
                offer.points.amount < 1 ||
                offer.points.amount > 10000000 ||
            !Array.isArray(offer.rooms) ||
                offer.rooms.length !== 1 ||
                !exactKeys(booked, ['code', 'name', 'quantity']) ||
                booked.quantity !== 1 ||
                typeof booked.name !== 'string' ||
                !booked.name ||
                booked.name.length > 160 ||
                booked.code !== marriottRoomCode(booked.name) ||
                typeof offer.rateName !== 'string' ||
                !offer.rateName ||
                offer.rateName.length > 160 ||
            marriottRestrictedRateTitle(offer.rateName) ||
            !exactKeys(cancel, ['refundable', 'description', 'deadline']) ||
                cancel.refundable !== true ||
                typeof cancel.deadline !== 'string' ||
                cancel.deadline.slice(0, 10) > query.checkIn ||
                marriottCancellationText(cancel.deadline) !== cancel.description)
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
    if (!roomPrice && !roomPoints && !publicNightly)
        changed();
}
export function validateMarriottEvidence(result: HotelPriceEvidence, query: HotelQuery): void {
    if (Object.hasOwn(result, 'accountProvenance') && !validHotelAccountAttestation(result, query))
        throw new HotelError('SITE_CHANGED', 'hotel-account-attestation');
    let roomHotels = 0;
    for (const hotel of result.hotels) {
        const offers = hotel.offers;
        if (hotel.brand !== '' || hotel.currency !== 'USD' || !offers.length)
            throw new HotelError('SITE_CHANGED', 'hotel-result');
        // One nightly headline is separate from room cash and reward stays. Detailed
        // room offers belong to one verified hotel per result, one room per payment.
        const room = offers.filter(offer => offer.marriottRoomPrice !== undefined);
        const reward = offers.filter(offer => offer.marriottRoomPoints !== undefined);
        const cards = offers.filter(offer => offer.marriottRoomPrice === undefined && offer.marriottRoomPoints === undefined);
        const invalidGroup = (list: HotelOffer[], payment: 'cash' | 'points') => list.length > 12 ||
            new Set(list.map(offer => JSON.stringify(offer.rooms))).size !== 1 ||
            list.some(offer => offer.payment !== payment ||
            offer.scope.unit !== 'all_rooms_stay');
        if ((room.length ||
            reward.length) && (roomHotels++ > 0 ||
            room.length && invalidGroup(room, 'cash') ||
            reward.length && invalidGroup(reward, 'points') ||
            room.some(offer => offer.marriottRoomPoints !== undefined)))
            throw new HotelError('SITE_CHANGED', 'hotel-result');
        if (cards.length > 1 || cards.some(offer => offer.payment !== 'cash' || offer.scope.unit !== 'per_room_night'))
            throw new HotelError('SITE_CHANGED', 'hotel-result');
        for (const offer of offers)
            validateMarriottOffer(offer, query);
    }
    if (result.cached || result.scan.candidateHotels === null || result.scan.scannedHotels === null || result.scan.captures !== undefined)
        throw new HotelError('SITE_CHANGED', 'hotel-capture-counts');
}
const resultKeys = new Set(['version', 'accountContext', 'accountProvenance', 'rateAudience', 'query', 'resolvedDestination', 'capturedAt', 'hotels', 'coverage', 'cached', 'scan', 'paymentCoverage']);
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
        result.version !== 7 ||
        result.accountContext !== 'identity-verified' ||
        result.rateAudience !== 'unverified' ||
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
    if (!exact(provenance, ['method', 'source', 'profile', 'transport', 'bindingEstablishedAt', 'provedBefore', 'provedAfter']) ||
        provenance.method !== 'same-source-identity-proof' ||
        provenance.source !== query.source ||
        provenance.profile !== query.profile ||
        !exact(provenance.transport, ['source', 'profile']) ||
        provenance.transport.source !== 'hilton' ||
        !profile(provenance.transport.profile))
        return false;
    const before = isoTime(provenance.provedBefore), after = isoTime(provenance.provedAfter), established = provenance.bindingEstablishedAt;
    if (before === undefined ||
        after === undefined ||
        typeof established !== 'number' ||
        !Number.isSafeInteger(established) ||
        established <= 0 ||
        established > before ||
        before > after)
        return false;
    const captured = (value: unknown) => { const time = isoTime(value); return time !== undefined && time >= before && time <= after; };
    if (!captured(result.capturedAt) || !Array.isArray(result.hotels))
        return false;
    for (const hotel of result.hotels) {
        if (!record(hotel) || Object.hasOwn(hotel, 'roomsCapturedAt') && !captured(hotel.roomsCapturedAt) || !Array.isArray(hotel.offers))
            return false;
        for (const offer of hotel.offers) {
            if (!record(offer) || !captured(offer.capturedAt))
                return false;
            if (Object.hasOwn(offer, 'nativePrice') && (!record(offer.nativePrice) || offer.nativePrice.rateAudience !== 'unverified'))
                return false;
        }
    }
    {
        if (!record(result.scan))
            return false;
        if (Object.hasOwn(result.scan, 'captures') && (!Array.isArray(result.scan.captures) ||
            result.scan.captures.some(capture => !record(capture) ||
            !captured(capture.capturedAt))))
            return false;
    }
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
        typeof raw.coverage !== 'string')
        throw accountAttestationError();
    validatePriceEvidence(raw, raw.query);
    validateMarriottEvidence(raw, raw.query);
    const result: HotelResult & {
        accountProvenance: HotelAccountProvenance;
    } = { ...structuredClone(raw), version: 7, accountContext: 'identity-verified', rateAudience: 'unverified', accountProvenance: structuredClone(provenance) };
    if (!validHotelAccountAttestation(result, raw.query))
        throw accountAttestationError();
    result.coverage = result.coverage.replaceAll('Identity and rate audience unverified.', 'Rate audience unverified.').replaceAll('identity and rate audience unverified.', 'rate audience unverified.') +
        ` Account identity verified for ${provenance.profile} before and after retrieval; member/public rate audience unverified.`;
    return result;
}
