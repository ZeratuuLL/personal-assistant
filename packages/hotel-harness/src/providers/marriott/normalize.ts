import { createHash } from 'node:crypto';
import { marriottPublicPricesMatch,type MarriottPublicPriceRequest,type MarriottPublicPriceResult,type MarriottRatesPart,type MarriottRoomPointsPart } from '../../../../browser-extension/src/hotel/providers/marriott/protocol.js';
import { HotelError } from '../../errors.js';
import { aggregatePaymentCoverage,hotelLocalTimedDeadline,offerEligibility,validateOffer } from '../../offers.js';
import { defaultMarriottMaxDistanceKm,marriottMaxDistanceKm,validateCriteria,validateQuery } from '../../request.js';
import { loyaltyPrograms } from '../../sources.js';
import type { HotelOffer,HotelPriceEvidence,HotelQuery,PaymentCoverage,SearchCriteria } from '../../types.js';
import { parseMarriottRoomOffers,parseMarriottRoomPoints,type MarriottRoomParseFailure,type MarriottRoomPointsParseFailure } from './room-offers.js';
export function assertMarriottPublicQuery(query: HotelQuery): void {
    validateQuery(query);
    if (query.source !== 'marriott')
        throw new HotelError('INVALID_INPUT');
    if (query.occupancy.length !== 1 || query.occupancy[0]!.adults < 1 || query.occupancy[0]!.adults > 3 || query.occupancy[0]!.childAges.length)
        throw new HotelError('OCCUPANCY_UNSUPPORTED');
    if (query.currency !== 'USD')
        throw new HotelError('CURRENCY_UNSUPPORTED');
    // Cash and/or displayed points; points always run on top of an internal cash proof.
    if (!query.payments.length || query.payments.some(payment => payment !== 'cash' && payment !== 'points'))
        throw new HotelError('PAYMENT_UNSUPPORTED');
}
const ratesReasonDetail: Record<MarriottRatesPart['reason'], string> = { 'cash-not-ready': 'cash results were not proven first', 'result-budget': 'the detailed response was omitted after its read because the aggregate result budget was reached', 'link-not-found': 'the hotel card showed no unique View Rates link', 'link-ambiguous': 'the hotel card showed more than one View Rates link', 'context-changed': 'the page changed during the room-rate lookup', 'navigation-unverified': 'the rate link navigation was not confirmed', 'no-navigation': 'the rate link did not open a new page', 'foreign-landing': 'the rate link left www.marriott.com', 'sign-in-landing': 'the rate link opened a sign-in page', 'landing-unverified': 'the rate page did not settle in time', 'reader-pending': 'the rate page was reached; its room rates are not read yet', 'header-mismatch': 'the room page did not show the verified hotel, dates and occupancy', 'controls-unverified': 'the room page tax or points controls were not the expected public controls', 'points-mode-active': 'the room page was showing points, not cash', 'tax-toggle-unverified': 'prices with taxes and fees could not be shown', 'room-missing': 'no public room card with a View Rates button was found', 'room-replaced': 'the selected room card was replaced and could not be found again', 'expand-unverified': 'the selected room card did not settle into new text after View Rates', 'rates-unparsed': 'taxes and fees were shown and the selected room card\'s text was captured but not parsed yet' };
const roomPointsReasonDetail: Record<MarriottRoomPointsPart['reason'], string> = { 'cash-not-ready': 'cash results were not proven first', 'result-budget': 'the detailed response was omitted after its read because the aggregate result budget was reached', 'rates-not-reached': 'the cash room step did not verify a room page', 'header-mismatch': 'the room page did not show the verified hotel, dates and occupancy', 'points-control-unverified': 'the required native points search controls were not available', 'points-actuation-unverified': 'a native points search action was not confirmed', 'points-mode-unverified': 'the room page did not settle in the site\'s points mode', 'landing-unverified': 'the points mode did not settle on one room page', 'foreign-landing': 'the points mode left www.marriott.com', 'room-missing': 'no named reward room card with a View Rates button was found', 'room-replaced': 'the reward room card was replaced and could not be found again', 'expand-unverified': 'the reward room card did not settle into new text', 'context-changed': 'the page changed during the room points lookup', 'timeout': 'the room points step ran out of time', 'points-unparsed': 'reward room text captured but not parsed yet' };
const roomParseDetail: Record<MarriottRoomParseFailure, string> = { 'room-unnamed': 'the selected room card had no unique room name', 'rows-incomplete': 'the room card text was incomplete', 'preface-mismatch': 'the room card did not start with its name and one Hide Rates control', 'segment-shape': 'a rate plan did not have the expected price, unit and fee lines', 'no-flexible-rate': 'no member or non-member rate with a supported rate heading was shown' };
const rewardParseDetail: Record<MarriottRoomPointsParseFailure, string> = { 'room-unnamed': 'the reward room card had no unique room name', 'rows-incomplete': 'the reward room card text was incomplete', 'preface-mismatch': 'the reward room card did not start with its name and one Hide Rates control', 'segment-shape': 'a reward card segment was neither the displayed Member Rate points per stay nor a recognized cash rate', 'no-reward-rate': 'no Member Rate reward with displayed points per stay and a dated or timed free-cancellation line was shown' };
// Accurate to the parsed rates: date-only deadlines, hotel-local cutoffs, or both.
function cancellationCoverage(deadlines: string[]): string {
    const timed = deadlines.filter(hotelLocalTimedDeadline).length;
    return timed === 0 ? 'cancellation deadlines are dates as displayed (time of day and time zone not stated)' :
        timed === deadlines.length ? 'cancellation cutoffs are hotel local times as displayed (UTC offset not stated)' :
            'cancellation deadlines are as displayed: dates without a time of day, or hotel local times without a UTC offset';
}
function cashCancellationCoverage(rates:{deadline:string|null}[]):string {
    const deadlines=rates.flatMap(rate=>rate.deadline===null?[]:[rate.deadline]);
    return `${deadlines.length} with displayed free-cancellation terms; ${rates.length-deadlines.length} with cancellation unverified` +
        (deadlines.length?`; for the rates with terms, ${cancellationCoverage(deadlines)}`:'');
}
export function normalizeMarriottPublicPrices(response: MarriottPublicPriceResult, query: HotelQuery, criteria: SearchCriteria = {}): HotelPriceEvidence {
    assertMarriottPublicQuery(query);
    validateCriteria(criteria);
    const action = response.kind === 'marriott-public-prices-v1' ? 'search-public-prices-v1' : 'search-public-prices-direct-v1';
    const wantsCash = query.payments.includes('cash'), wantsPoints = query.payments.includes('points');
    if (criteria.scanLimit !== undefined)
        throw new HotelError('INVALID_SEARCH', 'scan-limit-unsupported');
    const maxDistanceKm=criteria.maxDistanceKm??defaultMarriottMaxDistanceKm;
    if(maxDistanceKm>marriottMaxDistanceKm)throw new HotelError('INVALID_SEARCH','max-distance');
    const request: MarriottPublicPriceRequest = { source: 'marriott', profile: query.profile, action, query: { destination: query.destination, checkIn: query.checkIn, checkOut: query.checkOut, adults: query.occupancy[0]!.adults }, maxDistanceKm,name:criteria.name??null,brand:criteria.brand??null,rates:true, ...(query.payments.includes('points') ? { roomPoints: true as const } : {}) };
    if (!marriottPublicPricesMatch(response, request) || response.status !== 'ready')
        throw new HotelError('UNEXPECTED_RESPONSE');
    const capturedAt = new Date(response.page!.observedAt).toISOString();
    const native=response.page!.coverage,partial=native.unattemptedHotels>0;
    const scope = (unit: HotelOffer['scope']['unit']) => ({ unit, occupancy: structuredClone(query.occupancy), checkIn: query.checkIn, checkOut: query.checkOut });
    const roomEnvelope = (room: { roomCode: string; room: string }, rate: { title: string } & ({ cancellation: string; deadline: string } | { cancellation: null; deadline: null }), sourceLink: string, at: string) => ({
        rateName: rate.title, rooms: [{ code: room.roomCode, name: room.room, quantity: 1 }], scope: scope('all_rooms_stay'),
        cancellation: rate.cancellation === null ? {} : { refundable: true, description: rate.cancellation, deadline: rate.deadline }, sourceLink, capturedAt: at, eligibility: 'eligible' as const,
    });
    const detailByCode=new Map(response.details.map(detail=>[detail.propertyCode,detail]));
    const roomSummaries:string[]=[];let detailedVerified=0;
    const hotels = response.page!.properties.flatMap(property => {
        const code = 'marriott-' + createHash('sha256').update(property.propertyCode).digest('hex').slice(0, 16), offers: HotelOffer[] = [],detail=detailByCode.get(property.propertyCode)!;
        const rates=detail.rates,roomPoints=detail.roomPoints;
        const parsed = wantsCash && rates?.reason === 'rates-unparsed' && rates.room ? parseMarriottRoomOffers(rates.room, query) : null;
        const reward = wantsPoints && roomPoints?.reason === 'points-unparsed' && roomPoints.room ? parseMarriottRoomPoints(roomPoints.room, query) : null;
        const rewardRead=reward?.status==='parsed'?reward:null;
        const roomRead=parsed?.status==='parsed'?parsed:null,roomAt=roomRead?new Date(rates!.room!.observedAt).toISOString():capturedAt;
        if(roomRead||rewardRead)detailedVerified++;
        if(roomRead)roomSummaries.push(`${property.name}: ${roomRead.rates.length} verified stay total(s); ${cashCancellationCoverage(roomRead.rates)}`);
        if (roomRead)
            roomRead.rates.forEach((rate, i) => offers.push({ id: `${code}:room:${roomRead.roomCode}:${i}`, payment: 'cash', rateCode: `marriott-room-${i}-${rate.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)}`, productLabel: `Room rate (${rate.audience})`,
                ...roomEnvelope(roomRead, rate, property.reference!, roomAt),
                cash: { currency: 'USD', amount: rate.total, total: rate.total, taxesIncluded: 'included', feesIncluded: 'included', mandatoryCharges: 'verified', charges: [], feeInformation: [] },
                marriottRoomPrice: { source: 'marriott', surface: 'room-rate-list', totalLabel: 'Total Per Room', feeStatement: 'Taxes and all fees included', audienceLabel: rate.audience } }));
        if (wantsCash && property.amount!==null && property.reference!==null)
            offers.push({ id: code + ':nightly-from', payment: 'cash', rateCode: 'public-nightly-from', rateName: 'Displayed nightly-from', productLabel: 'Public nightly-from cash', rooms: [], scope: scope('per_room_night'), cancellation: {}, sourceLink: property.reference, capturedAt, cash: { currency: 'USD', amount: property.amount, taxesIncluded: 'unverified', feesIncluded: 'unverified', mandatoryCharges: 'unverified', charges: [], feeInformation: [] }, eligibility: 'eligible' });
        // Reward room points follow the unchanged cash offers: the displayed stay points only.
        const rewardRoom = rewardRead;
        if (rewardRoom)
            rewardRoom.rates.forEach((rate, i) => offers.push({ id: `${code}:room-points:${rewardRoom.roomCode}:${i}`, payment: 'points', rateCode: `marriott-room-points-${i}-${rate.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)}`, productLabel: 'Reward room rate (Member Rate)',
                ...roomEnvelope(rewardRoom, rate, property.reference!, new Date(roomPoints!.room!.observedAt).toISOString()),
                points: { program: loyaltyPrograms.marriott, amount: rate.points },
                marriottRoomPoints: { source: 'marriott', surface: 'room-rate-list', unitLabel: 'Points / Stay', audienceLabel: 'Member Rate', roomMatch: rewardRoom.match } }));
        for (const offer of offers) {
            validateOffer(offer, query);
            offer.eligibility = offerEligibility(offer, criteria);
        }
        const unattempted=rates?.reason==='cash-not-ready';
        const rewardDetail=rewardRoom?`Reward room ${rewardRoom.room} (${rewardRoom.match==='cash-room'?'same room as cash':'different room'}), ${rewardRoom.rates.length} points rate(s) for the stay; additional cash taxes/fees unverified`:undefined;
        const rewardFailure=reward&&reward.status!=='parsed'?rewardParseDetail[reward.reason]:roomPoints?roomPointsReasonDetail[roomPoints.reason]:'not attempted';
        const hotelPayments: PaymentCoverage = { cash: !wantsCash ? { status: 'not-requested' } : unattempted ? {status:'unverified',detail:'Selected within the distance boundary; cash detail was not attempted before the finite search budget expired'} : roomRead ? { status: 'available', detail: 'Room stay totals with taxes and all fees included as displayed; nightly-from headline is separate' } : { status: 'available', detail: `Public nightly-from cash; detailed total unverified (${rates?ratesReasonDetail[rates.reason]:'not attempted'})` }, points: !wantsPoints ? { status: 'not-requested' } : rewardRoom ? { status: 'available', detail: rewardDetail } : {status:'unverified',detail:roomPoints?.room?(action==='search-public-prices-v1'?`reward rates were not normalized (${rewardFailure})`:`Reward card not normalized (${rewardFailure})`):rewardFailure}, cash_points:{status:'not-requested'} };
        const roomsCoverage = roomRead ? `Room ${roomRead.room}: ${roomRead.rates.length} rate(s) with displayed stay totals; the provider states taxes and all fees are included (no breakdown shown); ${cashCancellationCoverage(roomRead.rates)}. Other room types` + (roomRead.skipped ? ` and ${roomRead.skipped} other rate plan(s) (prepay, package or other terms)` : '') + ' not normalized. The nightly-from headline is a separate per-night card figure, not a stay total. Reference links are not booking links or reproducible quote guarantees.' :
            rewardRoom ? 'Reference links are not booking links or reproducible quote guarantees.' : unattempted ? 'Selected within the distance boundary; room, cancellation, tax and fee details were not attempted before the finite search budget expired.' : 'Room type, cancellation, taxes and fees unverified. Reference links are not booking links or reproducible quote guarantees.';
        const rewardCoverage = rewardRoom ? ` Reward room ${rewardRoom.room} (${rewardRoom.match === 'cash-room' ? 'same room as the cash rates' : 'a different room from the cash rates'}): ${rewardRoom.rates.length} flexible reward rate(s) with displayed points for the full stay; additional cash taxes/fees for the reward stay unverified (none are taken from the cash rates); ${cancellationCoverage(rewardRoom.rates.map(rate => rate.deadline))}.` + (rewardRoom.skipped ? ` ${rewardRoom.skipped} other segment(s) on the reward card (cash, restricted or package) not normalized as reward rates.` : '') : '';
        return [{ code, name: property.name, address: '', brand: '', currency: 'USD', availability: offers.length?'public displayed rate':'selected; price not attempted', distanceKm:property.distanceKm, priceBasis: 'unverified' as const, offers, paymentCoverage: hotelPayments, scanned: rates!==undefined, roomsCapturedAt: !roomRead && rewardRoom ? new Date(roomPoints!.room!.observedAt).toISOString() : roomAt, roomsCached: false, roomsCoverage: roomsCoverage + rewardCoverage, ...(property.reference?{roomLink:property.reference}:{}) }];
    });
    const payments:PaymentCoverage=hotels.length===1?structuredClone(hotels[0]!.paymentCoverage):aggregatePaymentCoverage(query,hotels);
    if(wantsPoints&&!partial&&payments.points.status==='unverified')payments.points.detail=action==='search-public-prices-direct-v1'?`reward-room points attempted for ${native.attemptedHotels} of ${native.selectedHotels} selected hotel(s)`:`Room points not read: ${payments.points.detail??'unverified'}`;
    if(partial)for(const payment of query.payments){const row=payments[payment];row.detail=`Partial coverage: ${native.attemptedHotels} of ${native.selectedHotels} selected hotel(s) received detailed attempts${row.detail?`; ${row.detail}`:''}`;}
    const budgetUnverifiedOffers = hotels.reduce((n, h) => n + h.offers.filter(offer => offer.eligibility === 'budget-unverified').length, 0);
    const noVerifiedPriceHotels=Math.max(0,native.attemptedHotels-detailedVerified-native.failedHotels);
    const coverage=`Marriott catalog ${native.catalogHotels}; ${native.matchingHotels} matched; ${native.withinDistanceHotels} within ${native.maxDistanceKm} km; ${native.distanceUnknownHotels} excluded because distance was unknown; ${native.selectedHotels} selected; ${native.attemptedHotels} detailed attempts; ${native.publicPricedHotels} public nightly prices; ${noVerifiedPriceHotels} no verified detailed price; ${native.failedHotels} failed; ${native.unattemptedHotels} unattempted; scan stopped for ${native.stopReason}. Provider-reported straight-line distance from the resolved destination was validated in native Distance order across contiguous result pages. Requested dates and occupancy were reverified on every page.${response.page!.documentRead==='replacement'?' Search evidence came from one verified replacement results document; prior document evidence was discarded.':''} ${roomSummaries.join('; ')}${response.page!.failures.length?' Card failures: '+response.page!.failures.map(f=>`${f.reason} ${f.count}`).join('; ')+'.':''}`;
    return { query: structuredClone(query), capturedAt, hotels, cached: false, paymentCoverage: payments, coverage, scan: { candidateHotels:native.catalogHotels, scannedHotels:native.attemptedHotels, pricedHotels: hotels.filter(h=>h.offers.length>0).length, eligibleHotels: hotels.filter(h => h.offers.some(offer => offer.eligibility === 'eligible')).length, truncated:native.stopReason!=='completed'||native.unattemptedHotels>0, ranking: 'native payment alternatives; no price ranking', budgetUnverifiedOffers, catalogHotels:native.catalogHotels,matchingHotels:native.matchingHotels,withinDistanceHotels:native.withinDistanceHotels,distanceUnknownHotels:native.distanceUnknownHotels,selectedHotels:native.selectedHotels,attemptedHotels:native.attemptedHotels,publicPricedHotels:native.publicPricedHotels,noVerifiedPriceHotels,failedHotels:native.failedHotels,unattemptedHotels:native.unattemptedHotels,stopReason:native.stopReason,maxDistanceKm:native.maxDistanceKm,distanceBasis:native.basis,distanceScope:'marriott-only',distanceCatalogExtent:native.extent } };
}
