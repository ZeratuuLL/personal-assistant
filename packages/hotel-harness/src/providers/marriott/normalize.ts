import { createHash } from 'node:crypto';
import { marriottPublicPricesMatch,type MarriottPublicPriceRequest,type MarriottPublicPriceResult,type MarriottRatesPart,type MarriottRoomPointsPart } from './protocol.js';
import { HotelError } from '../../errors.js';
import { aggregatePaymentCoverage,hotelLocalTimedDeadline,validateOffer } from '../../offers.js';
import { defaultMarriottMaxDistanceKm,marriottMaxDistanceKm,retainedCriteria,validateCriteria,validateQuery } from '../../request.js';
import { loyaltyPrograms } from '../../sources.js';
import type { HotelOffer,HotelPriceEvidence,HotelQuery,PaymentCoverage,SearchCriteria } from '../../types.js';
import { isMarriottCardRows,isMarriottPointsCardRows,parseMarriottPointsCards,parseMarriottRoomCards,parseMarriottRoomOffers,parseMarriottRoomPoints,type MarriottCardCancellation,type MarriottRoomParseFailure,type MarriottRoomPointsParseFailure } from './room-offers.js';
import { validMarriottOfferEvidence } from './offer-evidence.js';
import { distanceScanProjection } from '../../distance-scan.js';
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
const ratesReasonDetail: Record<MarriottRatesPart['reason'], string> = { 'cash-not-ready': 'cash results were not proven first', 'catalog-price-missing': 'the selected hotel card showed no unique public nightly price', 'result-budget': 'this hotel\'s detail was not completed because a finite result budget (the aggregate result size or the operation\'s command budget) was reached; no detail read for it is reported', 'link-not-found': 'the hotel card showed no unique View Rates link', 'link-ambiguous': 'the hotel card showed more than one View Rates link', 'context-changed': 'the page changed during the room-rate lookup', 'navigation-unverified': 'the rate link navigation was not confirmed', 'no-navigation': 'the rate link did not open a new page', 'foreign-landing': 'the rate link left www.marriott.com', 'sign-in-landing': 'the rate link opened a sign-in page', 'landing-unverified': 'the rate page did not settle in time', 'access-denied': 'Marriott answered the rate link with its "Access Denied" page; no further hotel detail was requested', 'reader-pending': 'the rate page was reached; its room rates are not read yet', 'header-mismatch': 'the room page did not show the verified hotel, dates and occupancy', 'controls-unverified': 'the room page tax or points controls were not the expected public controls', 'points-mode-active': 'the room page was showing points, not cash', 'tax-toggle-unverified': 'prices with taxes and fees could not be shown', 'room-missing': 'no public room card with a View Rates button was found', 'room-replaced': 'the selected room card was replaced and could not be found again', 'expand-unverified': 'the selected room card did not settle into new text after View Rates', 'rates-unparsed': 'taxes and fees were shown and the selected room card\'s text was captured but not parsed yet' };
const roomPointsReasonDetail: Record<MarriottRoomPointsPart['reason'], string> = { 'cash-not-ready': 'cash results were not proven first', 'result-budget': 'this hotel\'s detail was not completed because a finite result budget (the aggregate result size or the operation\'s command budget) was reached; no detail read for it is reported', 'rates-not-reached': 'the cash room step did not verify a room page', 'header-mismatch': 'the room page did not show the verified hotel, dates and occupancy', 'points-control-unverified': 'the required native points search controls were not available', 'points-actuation-unverified': 'a native points search action was not confirmed', 'points-mode-unverified': 'the room page did not settle in the site\'s points mode', 'landing-unverified': 'the points mode did not settle on one room page', 'foreign-landing': 'the points mode left www.marriott.com', 'room-missing': 'no named reward room card with a View Rates button was found', 'room-replaced': 'the reward room card was replaced and could not be found again', 'expand-unverified': 'the reward room card did not settle into new text', 'context-changed': 'the page changed during the room points lookup', 'timeout': 'the room points step ran out of time', 'points-unparsed': 'reward room text captured but not parsed yet' };
const roomParseDetail: Record<MarriottRoomParseFailure, string> = { 'room-unnamed': 'the selected room card had no unique room name', 'rows-incomplete': 'the room card text was incomplete', 'preface-mismatch': 'the room card did not start with its name and one Hide Rates control', 'segment-shape': 'a rate plan did not have the expected price, unit and fee lines', 'no-flexible-rate': 'no member or non-member rate with a supported rate heading was shown' };
const rewardParseDetail: Record<MarriottRoomPointsParseFailure, string> = { 'room-unnamed': 'the reward room card had no unique room name', 'rows-incomplete': 'the reward room card text was incomplete', 'preface-mismatch': 'the reward room card did not start with its name and one Hide Rates control', 'segment-shape': 'a reward card segment was neither the displayed Member Rate points per stay nor a recognized cash rate', 'no-reward-rate': 'no Member Rate reward with displayed points per stay and a dated or timed free-cancellation line was shown' };
// Accurate to the parsed rates: date-only deadlines, hotel-local cutoffs, or both.
function cancellationCoverage(deadlines: string[]): string {
    const timed = deadlines.filter(hotelLocalTimedDeadline).length;
    return timed === 0 ? 'cancellation deadlines are dates as displayed (time of day and time zone not stated)' :
        timed === deadlines.length ? 'cancellation cutoffs are hotel local times as displayed (UTC offset not stated)' :
            'cancellation deadlines are as displayed: dates without a time of day, or hotel local times without a UTC offset';
}
/** One `marriott-room-rates` note per run of whole property summaries that fits the result's
 * 2048-character note bound; a summary is never cut or merged with invented text. */
function roomRateNotes(summaries:string[]):{code:string;detail:string}[]{
    const notes:{code:string;detail:string}[]=[];
    for(const summary of summaries){
        const last=notes.at(-1);
        if(last&&last.detail.length+2+summary.length<=2048)last.detail+='; '+summary;
        else notes.push({code:'marriott-room-rates',detail:summary});
    }
    return notes;
}
/** The card rates' cancellation as read from their Rate Details dialogs, by kind. */
function cardCancellationCoverage(rates:{cancellation:MarriottCardCancellation}[]):string {
    const count=(test:(c:MarriottCardCancellation)=>boolean)=>rates.filter(rate=>test(rate.cancellation)).length;
    const refundable=count(c=>c.refundable===true),non=count(c=>c.refundable===false),text=count(c=>c.refundable===undefined&&!!c.description),none=count(c=>!c.description);
    const deadlines=rates.flatMap(rate=>rate.cancellation.deadline?[rate.cancellation.deadline]:[]);
    return [refundable?`${refundable} with a displayed free-cancellation deadline (${cancellationCoverage(deadlines)})`:'',non?`${non} shown as non-refundable`:'',text?`${text} with displayed cancellation terms whose refundability was not recognized`:'',none?`${none} with cancellation terms not captured`:''].filter(Boolean).join('; ')+' (cancellation terms from each rate\'s "Rate Details")';
}
function cashCancellationCoverage(rates:{deadline:string|null}[]):string {
    const deadlines=rates.flatMap(rate=>rate.deadline===null?[]:[rate.deadline]);
    return `${deadlines.length} with displayed free-cancellation terms; ${rates.length-deadlines.length} with cancellation unverified` +
        (deadlines.length?`; for the rates with terms, ${cancellationCoverage(deadlines)}`:'');
}
/** The detail stopped at Marriott's "Access Denied" page: which hotel, and that nothing was retried. */
function deniedNote(response: MarriottPublicPriceResult):{code:string;detail:string}[] {
    if(response.attempts.stopReason!=='access-denied')return [];
    const at=response.details.findIndex(detail=>detail.rates?.reason==='access-denied'),hotel=response.page!.properties[at];
    const selected=response.page!.coverage.catalog.withinDistance;
    return [{code:'marriott-access-denied',detail:`Marriott blocked further pages ("Access Denied") at hotel ${at+1} of ${selected}${hotel?` (${hotel.name})`:''}; the remaining ${Math.max(0,selected-at-1)} hotel(s) were not opened (their results-list prices stay) and nothing was retried. Try again later.`}];
}
export function normalizeMarriottPublicPrices(response: MarriottPublicPriceResult, query: HotelQuery, criteria: SearchCriteria = {}): HotelPriceEvidence {
    assertMarriottPublicQuery(query);
    validateCriteria(criteria);
    const action = response.kind === 'marriott-public-prices-v1' ? 'search-public-prices-v1' : 'search-public-prices-direct-v1';
    const wantsCash = query.payments.includes('cash'), wantsPoints = query.payments.includes('points');
    const maxDistanceKm=criteria.maxDistanceKm??defaultMarriottMaxDistanceKm;
    if(maxDistanceKm>marriottMaxDistanceKm)throw new HotelError('INVALID_SEARCH','max-distance');
    const request: MarriottPublicPriceRequest = { source: 'marriott', profile: query.profile, action, query: { destination: query.destination, checkIn: query.checkIn, checkOut: query.checkOut, adults: query.occupancy[0]!.adults }, maxDistanceKm,name:criteria.name??null,brand:criteria.brand??null,rates:true, ...(query.payments.includes('points') ? { roomPoints: true as const } : {}) };
    if (!marriottPublicPricesMatch(response, request) || response.status !== 'ready')
        throw new HotelError('UNEXPECTED_RESPONSE');
    const capturedAt = new Date(response.page!.observedAt).toISOString();
    const native=response.page!.coverage,attempts=response.attempts,partial=attempts.attempted<native.catalog.withinDistance;
    const scope = (unit: HotelOffer['scope']['unit']) => ({ unit, occupancy: structuredClone(query.occupancy), checkIn: query.checkIn, checkOut: query.checkOut });
    const roomEnvelope = (room: { roomCode: string; room: string }, rate: { title: string } & ({ cancellation: string; deadline: string } | { cancellation: null; deadline: null }), sourceLink: string, at: string) => ({
        rateName: rate.title, rooms: [{ code: room.roomCode, name: room.room, quantity: 1 }], scope: scope('all_rooms_stay'),
        cancellation: rate.cancellation === null ? {} : { refundable: true, description: rate.cancellation, deadline: rate.deadline }, sourceLink, capturedAt: at,
    });
    const cardEnvelope = (room: { roomCode: string; room: string }, title: string, cancellation: MarriottCardCancellation, sourceLink: string, at: string) => ({
        rateName: title, rooms: [{ code: room.roomCode, name: room.room, quantity: 1 }], scope: scope('all_rooms_stay'), cancellation: structuredClone(cancellation), sourceLink, capturedAt: at,
    });
    const detailByCode=new Map(response.details.map(detail=>[detail.propertyCode,detail]));
    const roomSummaries:string[]=[];let detailedVerified=0;
    const hotels = response.page!.properties.flatMap(property => {
        const code = 'marriott-' + createHash('sha256').update(property.propertyCode).digest('hex').slice(0, 16), offers: HotelOffer[] = [],detail=detailByCode.get(property.propertyCode)!;
        const rates=detail.rates,roomPoints=detail.roomPoints;
        // Live room cards (canonical card rows, either reason) are parsed by their own reader: every card of the page.
        const cashRooms = wantsCash && rates?.room && isMarriottCardRows(rates.room.rows) ? [rates.room, ...rates.rooms ?? []] : [];
        const cardReads = cashRooms.map(room => parseMarriottRoomCards(room, query)), cardRead = cardReads[0] ?? null;
        const cards = cardReads.flatMap((read, i) => read.status === 'parsed' ? [{...read, at: new Date(cashRooms[i]!.observedAt).toISOString()}] : []);
        const card = cards[0] ?? null;
        const parsed = !cardRead && wantsCash && rates?.reason === 'rates-unparsed' && rates.room ? parseMarriottRoomOffers(rates.room, query) : null;
        // Live points-mode room cards (canonical points rows, either reason) are parsed by their own reader: every card of the page.
        const pointsRooms = wantsPoints && roomPoints?.room && isMarriottPointsCardRows(roomPoints.room.rows) ? [roomPoints.room, ...roomPoints.rooms ?? []] : [];
        const pointsReads = pointsRooms.map(room => parseMarriottPointsCards(room, query)), pointsRead = pointsReads.find(read => read.status === 'parsed') ?? pointsReads[0] ?? null;
        const pointsCards = pointsReads.flatMap((read, i) => read.status === 'parsed' ? [{...read, at: new Date(pointsRooms[i]!.observedAt).toISOString()}] : []);
        const pointsCard = pointsCards[0] ?? null;
        const reward = !pointsRead && wantsPoints && roomPoints?.reason === 'points-unparsed' && roomPoints.room ? parseMarriottRoomPoints(roomPoints.room, query) : null;
        const rewardRead=reward?.status==='parsed'?reward:null;
        const roomRead=parsed?.status==='parsed'?parsed:null,roomAt=roomRead||card?new Date(rates!.room!.observedAt).toISOString():capturedAt;
        if(roomRead||card||rewardRead||pointsCard)detailedVerified++;
        const cardRates = cards.flatMap(c => c.quote === 'rates' ? c.rates : []), fromOnly = cards.filter(c => c.quote === 'from').length;
        const omittedRates = cards.reduce((sum, c) => sum + (c.quote === 'rates' ? c.omitted : 0), 0);
        const cardTaxes = !card ? '' : cards.every(c => c.taxes === 'checked') ? 'taxes and fees shown' : 'taxes and fees not proven included';
        if(card)roomSummaries.push(`${property.name}: ${cards.length} room type(s); ${cardRates.length} displayed stay total(s)${fromOnly?`; ${fromOnly} room type(s) from-price only (rate plans not read)`:''}; ${cardTaxes}${cardRates.length?`; ${cardCancellationCoverage(cardRates)}`:''}`);
        for (const c of cards) {
            const shown = c.taxes === 'checked', at = c.at;
            // A stay total only with taxes and fees proven shown; otherwise the displayed amount, charges unverified.
            const cardCash = (total: number) => shown ? { currency: 'USD', amount: total, total, taxesIncluded: 'included' as const, feesIncluded: 'included' as const, mandatoryCharges: 'verified' as const, charges: [], feeInformation: [] }
                : { currency: 'USD', amount: total, taxesIncluded: 'unverified' as const, feesIncluded: 'unverified' as const, mandatoryCharges: 'unverified' as const, charges: [], feeInformation: [] };
            const evidence = (quote: 'rate' | 'from-price', audienceLabel: string | null, rateDescription: string | null = null, inclusions: string[] = []) => ({ kind: 'room-card-total' as const, quote, totalLabel: 'Total Per Room' as const, taxes: shown ? 'shown-with-taxes-and-fees' as const : 'taxes-unverified' as const, feeLabel: c.feeLabel, audienceLabel, rateDescription, inclusions });
            if (c.quote === 'rates')
                c.rates.forEach((rate, i) => offers.push({ id: `${code}:room:${c.roomCode}:${i}`, payment: 'cash', rateCode: `marriott-room-${i}-${rate.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)}`, productLabel: `Room rate (${rate.audience})`,
                    ...cardEnvelope(c, rate.title, rate.cancellation, property.reference!, at), cash: cardCash(rate.total), providerEvidence: evidence('rate', rate.audience, rate.description, rate.inclusions) }));
            else offers.push({ id: `${code}:room-from:${c.roomCode}`, payment: 'cash', rateCode: 'marriott-room-from-price', productLabel: 'Room from-price (Total Per Room)',
                ...cardEnvelope(c, 'Rates from', {}, property.reference!, at), cash: cardCash(c.total), providerEvidence: evidence('from-price', null) });
        }
        if(roomRead)roomSummaries.push(`${property.name}: ${roomRead.rates.length} verified stay total(s); ${cashCancellationCoverage(roomRead.rates)}`);
        if (roomRead)
            roomRead.rates.forEach((rate, i) => offers.push({ id: `${code}:room:${roomRead.roomCode}:${i}`, payment: 'cash', rateCode: `marriott-room-${i}-${rate.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)}`, productLabel: `Room rate (${rate.audience})`,
                ...roomEnvelope(roomRead, rate, property.reference!, roomAt),
                cash: { currency: 'USD', amount: rate.total, total: rate.total, taxesIncluded: 'included', feesIncluded: 'included', mandatoryCharges: 'verified', charges: [], feeInformation: [] },
                providerEvidence: { kind:'room-rate-total', totalLabel: 'Total Per Room', feeStatement: 'Taxes and all fees included', audienceLabel: rate.audience } }));
        if (wantsCash && property.amount!==null && property.reference!==null)
            offers.push({ id: code + ':nightly-from', payment: 'cash', rateCode: 'public-nightly-from', rateName: 'Displayed nightly-from', productLabel: 'Public nightly-from cash', rooms: [], scope: scope('per_room_night'), cancellation: {}, sourceLink: property.reference, capturedAt, cash: { currency: 'USD', amount: property.amount, taxesIncluded: 'unverified', feesIncluded: 'unverified', mandatoryCharges: 'unverified', charges: [], feeInformation: [] } });
        // Reward room points follow the unchanged cash offers: the displayed stay points only.
        const rewardRoom = rewardRead;
        if (rewardRoom)
            rewardRoom.rates.forEach((rate, i) => offers.push({ id: `${code}:room-points:${rewardRoom.roomCode}:${i}`, payment: 'points', rateCode: `marriott-room-points-${i}-${rate.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)}`, productLabel: 'Reward room rate (Member Rate)',
                ...roomEnvelope(rewardRoom, rate, property.reference!, new Date(roomPoints!.room!.observedAt).toISOString()),
                points: { program: loyaltyPrograms.marriott, amount: rate.points },
                providerEvidence: { kind:'reward-room-points', unitLabel: 'Points / Stay', audienceLabel: 'Member Rate', roomMatch: rewardRoom.match } }));
        for (const pc of pointsCards)
            pc.rates.forEach((rate, i) => offers.push({ id: `${code}:room-points:${pc.roomCode}:${i}`, payment: 'points', rateCode: `marriott-room-points-${i}-${rate.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)}`, productLabel: 'Reward room rate (points mode)',
                ...cardEnvelope(pc, rate.title, rate.cancellation, property.reference!, pc.at),
                points: { program: loyaltyPrograms.marriott, amount: rate.points },
                providerEvidence: { kind: 'reward-card-points', totalLabel: rate.label, roomMatch: pc.match, rateDescription: rate.description, inclusions: rate.inclusions } }));
        const pointsRates = pointsCards.flatMap(pc => pc.rates), pointsSkipped = pointsCards.reduce((sum, pc) => sum + pc.skipped + pc.omitted, 0);
        for (const offer of offers) {
            validateOffer(offer, query);
            if (!validMarriottOfferEvidence(offer))
                throw new HotelError('SITE_CHANGED', 'normalized-offer');
        }
        const unattempted=rates?.reason==='cash-not-ready',catalogPriceMissing=rates?.reason==='catalog-price-missing';
        const rewardDetail=rewardRoom?`Reward room ${rewardRoom.room} (${rewardRoom.match==='cash-room'?'same room as cash':'different room'}), ${rewardRoom.rates.length} points rate(s) for the stay; additional cash taxes/fees unverified`:undefined;
        const rewardFailure=pointsRead&&pointsRead.status!=='parsed'?rewardParseDetail[pointsRead.reason]:reward&&reward.status!=='parsed'?rewardParseDetail[reward.reason]:roomPoints?roomPointsReasonDetail[roomPoints.reason]:'not attempted';
        const hotelPayments: PaymentCoverage = { cash: !wantsCash ? { status: 'not-requested' } : unattempted ? {status:'unverified',detail:'Selected within the distance boundary; cash detail was not attempted before the finite search budget expired'} : catalogPriceMissing ? {status:'unverified',detail:ratesReasonDetail['catalog-price-missing']} : roomRead ? { status: 'available', detail: 'Room stay totals with taxes and all fees included as displayed; nightly-from headline is separate' } : card ? { status: 'available', detail: `${cardRates.length ? `Room stay totals for ${cards.length} room type(s)` : 'Room from-price stay totals'} as displayed (${cards.every(c => c.taxes === 'checked') ? 'shown with taxes and fees' : 'taxes and fees not proven included'}); nightly-from headline is separate` } : { status: 'available', detail: `Public nightly-from cash; detailed total unverified (${rates?ratesReasonDetail[rates.reason]:'not attempted'})` }, points: !wantsPoints ? { status: 'not-requested' } : pointsCard ? { status: 'available', detail: `${pointsRates.length} points rate(s) for the stay across ${pointsCards.length} reward room type(s), read in the site's points mode; additional cash taxes/fees unverified` } : rewardRoom ? { status: 'available', detail: rewardDetail } : {status:'unverified',detail:roomPoints?.room?(action==='search-public-prices-v1'?`reward rates were not normalized (${rewardFailure})`:`Reward card not normalized (${rewardFailure})`):rewardFailure}, cash_points:{status:'not-requested'} };
        const fees = [...new Set(cards.flatMap(c => c.feeLabel ? [c.feeLabel] : []))];
        const unread = cashRooms.length - cards.length;
        const cardCoverage = card ? `${cards.length} room type(s) read from the room page, every rate each lists (member, non-member, package, prepay and non-refundable rates included, labelled): ${cardRates.length} rate(s) with displayed stay totals ("Total Per Room")${fromOnly ? `; ${fromOnly} room type(s) only their card's own from-price stay total ("Rates from" … "Total Per Room"; rate plan, possibly prepaid or non-refundable, not read)` : ''}${omittedRates ? `; ${omittedRates} listed rate(s) not captured` : ''}${unread ? `; ${unread} room card(s) not parsed` : ''}; ${cards.every(c => c.taxes === 'checked') ? 'shown with the page\'s "Show with taxes and fees" control checked (no breakdown shown)' : 'the page\'s "Show with taxes and fees" control was not proven checked, so taxes and fees may be excluded'}${fees.length ? `; the cards state ${fees.map(fee => `"${fee}"`).join(', ')}` : ''}; ${cardRates.length ? cardCancellationCoverage(cardRates) : 'cancellation terms not captured'}. The nightly-from headline is a separate per-night card figure, not a stay total. Reference links are not booking links or reproducible quote guarantees.` : null;
        const roomsCoverage = cardCoverage ?? (roomRead ? `Room ${roomRead.room}: ${roomRead.rates.length} rate(s) with displayed stay totals; the provider states taxes and all fees are included (no breakdown shown); ${cashCancellationCoverage(roomRead.rates)}. Other room types` + (roomRead.skipped ? ` and ${roomRead.skipped} other rate plan(s) (prepay, package or other terms)` : '') + ' not normalized. The nightly-from headline is a separate per-night card figure, not a stay total. Reference links are not booking links or reproducible quote guarantees.' :
            rewardRoom || pointsCard ? 'Reference links are not booking links or reproducible quote guarantees.' : unattempted ? 'Selected within the distance boundary; room, cancellation, tax and fee details were not attempted before the finite search budget expired.' : catalogPriceMissing ? 'Selected within the distance boundary; the card showed no unique public nightly price, so room, cancellation, tax and fee details remain unverified.' : 'Room type, cancellation, taxes and fees unverified. Reference links are not booking links or reproducible quote guarantees.');
        const rewardCoverage = pointsCard ? ` ${pointsCards.length} reward room type(s) read in the site's own "Use Points/Awards" mode: ${pointsRates.length} reward rate(s) with displayed points for the full stay, every one each card lists (labelled); additional cash taxes/fees for the reward stays unverified (none are taken from the cash rates); ${cardCancellationCoverage(pointsRates)}.` + (pointsSkipped ? ` ${pointsSkipped} listed reward rate(s) (points + cash, per-night only, or not captured) not priced.` : '') : rewardRoom ? ` Reward room ${rewardRoom.room} (${rewardRoom.match === 'cash-room' ? 'same room as the cash rates' : 'a different room from the cash rates'}): ${rewardRoom.rates.length} flexible reward rate(s) with displayed points for the full stay; additional cash taxes/fees for the reward stay unverified (none are taken from the cash rates); ${cancellationCoverage(rewardRoom.rates.map(rate => rate.deadline))}.` + (rewardRoom.skipped ? ` ${rewardRoom.skipped} other segment(s) on the reward card (cash, restricted or package) not normalized as reward rates.` : '') : '';
        return [{ code, name: property.name, address: '', brand: '', currency: 'USD', distanceKm:property.distanceKm, offers, paymentCoverage: hotelPayments, roomsCapturedAt: !roomRead && !card && (rewardRoom || pointsCard) ? new Date(roomPoints!.room!.observedAt).toISOString() : roomAt, roomsCoverage: roomsCoverage + rewardCoverage, ...(property.reference?{roomLink:property.reference}:{}) }];
    });
    const payments:PaymentCoverage=hotels.length===1?structuredClone(hotels[0]!.paymentCoverage):aggregatePaymentCoverage(query,hotels);
    if(wantsPoints&&!partial&&payments.points.status==='unverified')payments.points.detail=action==='search-public-prices-direct-v1'?`reward-room points attempted for ${attempts.attempted} of ${native.catalog.withinDistance} selected hotel(s)`:`Room points not read: ${payments.points.detail??'unverified'}`;
    if(partial)for(const payment of query.payments){const row=payments[payment];row.detail=`Partial coverage: ${attempts.attempted} of ${native.catalog.withinDistance} selected hotel(s) received detailed attempts${row.detail?`; ${row.detail}`:''}`;}
    const noVerifiedPriceHotels=Math.max(0,attempts.attempted-detailedVerified-attempts.failed);
    const notes=[{code:'marriott-distance-order',detail:`Provider-reported straight-line distance from the resolved destination was validated in native Distance order across contiguous result pages. Requested dates and occupancy were reverified on every page.${response.page!.documentRead==='replacement'?' Search evidence came from one verified replacement results document; prior document evidence was discarded.':''}`},...roomRateNotes(roomSummaries),...(response.page!.failures.length?[{code:'marriott-card-failures',detail:response.page!.failures.map(f=>`${f.reason} ${f.count}`).join('; ')}]:[]),...deniedNote(response)];
    return { query: structuredClone(query), criteria:retainedCriteria(criteria), capturedAt, hotels, cached: false, paymentCoverage: payments, notes, scan: distanceScanProjection('marriott',{catalog:{...native.catalog},attempts:{...attempts,noVerifiedPrice:noVerifiedPriceHotels},maxDistanceKm:native.maxDistanceKm,catalogPrices:{...native.catalogPrices}}) };
}
