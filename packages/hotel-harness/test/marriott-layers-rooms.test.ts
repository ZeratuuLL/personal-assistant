import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {marriottLayers} from '../src/providers/marriott/layers.js';
import type {HotelPage, Rate, RoomPageRead} from '../src/layers/reader.js';
import {noGate} from './fixtures/account-diagnostics.js';
import {pageSeams, timedOutReason} from '../src/connector/page-budget.js';
import {renderLayer} from '../src/layers/render.js';
import {layerFixture} from './fixtures/layers.js';
import {shortPages} from './fixtures/page-guard.js';
import {directHref, fastTiming, header, marriottEngineFixture, resultsPage, type Hotel, type Page, type RoomCard, type Router, type FakeMarriottSite} from './fixtures/marriott-connector.js';

// Layered level 3 (`rooms`) on the RateCardV2 room page: live 2026-10-19/20 samples, kept from the
// retired one-shot search suite. The dated room link redirects to the bare room URL (M-2b).
const jw: Hotel = {name: 'JW Marriott Miami', code: 'MIAJW', amount: 401, miles: 1.5};
function site(hotels: Hotel[], extra: (href: string, site: FakeMarriottSite) => ReturnType<Router> | null = () => null): Router {
    return (href, s) => extra(href, s) ?? (href.startsWith(directHref) ? {html: resultsPage(hotels)} : {html: '<main></main>'});
}
const query = {destination: 'Miami, FL, USA', checkIn: '2026-11-23', checkOut: '2026-11-26', adults: 2, currency: 'USD', payments: ['cash' as const, 'points' as const]};
const hotel = {status: 'read', hotel: jw.name, amenities: [], information: {text: ''}, rooms: [], ref: {code: jw.code, hotel: null}} as HotelPage & {status: 'read'};
/** `verify`: the first named room's rates to verify, or one list per named room; `wrap` may change the
 * site's dispatch (an injected connector timeout). */
async function rooms(t: TestContext, router: Router, names: string[], payments: ('cash' | 'points')[] = ['cash'], verify: Rate[] | Rate[][] = [], wrap?: (site: FakeMarriottSite) => void): Promise<RoomPageRead[]> {
    const f = await marriottEngineFixture(t, router);
    wrap?.(f.site);
    const lists = (verify.length && Array.isArray(verify[0]) ? verify : [verify]) as Rate[][];
    // A verify pair carries its saved listing (dispatch passes the saved rooms result).
    const listed = (rates: Rate[]) => ({status: 'read' as const, summary: 'Saved listing.', features: [], rates, verified: []});
    return marriottLayers.rooms({profile: 'personal', query, payments, rooms: names.map((name, i) => ({hotel, room: {name}, verify: lists[i] ?? [], ...lists[i]?.length ? {listed: listed(lists[i]!)} : {}}))},
        {connector: {assertWorker: noGate, sessions: f.sessions, connect: f.siteConnect, marriottTiming: fastTiming}});
}
const read = (page: RoomPageRead | undefined) => { assert.equal(page?.status, 'read', JSON.stringify(page)); return page as RoomPageRead & {status: 'read'}; };

const bareRooms = 'https://www.marriott.com/reservation/rateListMenu.mi';
const liveRows = (rows: string[]) => rows.map(row => row === 'Select' ? '<button type="button">Select</button>' : `<div>${row}</div>`).join('');
const liveRoomsPage = (rooms: RoomCard[], o: {header?: string; extra?: string} = {}) => `<main><div class="search-header"><button type="button" class="hover-60 new-search-hover-60">${o.header ?? 'STAY DATES (3 NIGHTS) Mon, Nov 23Thu, Nov 26'}</button><button type="button" class="search__rates t-font-s search-button">1 Room, 2 Guests</button><button type="button" class="t-font-s search-button">Lowest Regular Rate</button><input id="b6733e53" name="useRewardsPoints" type="checkbox" class="use-point-new-search" aria-label="useRewardsPoints" role="checkbox"><label for="b6733e53">Use Points/Awards</label><button type="button" class="find-btn new-edit-button" role="link">Edit</button></div>${o.extra ?? ''}<h1 data-testid="book-Title">Select a Room and Rate</h1><input type="checkbox" id="Showwithtaxesandfees" data-testid="showFullPrice"><label for="Showwithtaxesandfees">Show with taxes and fees</label><div data-testid="roomdetails">${rooms.map(room => `<div class="room-container mb-3"><span class="t-font-s room-name">${room.name}</span>${liveRows(room.preface)}<button type="button" data-testid="rate-button">View Rates</button><div class="rates"></div></div>`).join('')}</div></main>`;
// a collapsed from-price summary and View Rates; the click re-renders the card with li.rate__slide rates.
interface Slide {title: string; popular?: boolean; description?: string; policy?: string; nightly: number; total: number}
const observedSlides: Slide[] = [
    {title: 'Flexible Rate', popular: true, nightly: 232, total: 695},
    {title: 'Prepay Non-refundable', description: 'Changes up to 7 days prior to stay, prepay in full, non-refundable if cancelled more than 1 day after booking', nightly: 193, total: 579},
    {title: 'Stay for Breakfast Rate', description: 'Includes breakfast for 2 adults daily', nightly: 265, total: 795},
    {title: 'Semi-Flexible Rate', nightly: 220, total: 661},
];
const fee = '<div class="taxes-label mb-1">Includes 30 USD Destination Fee</div>';
const slideHtml = (slide: Slide, clone = false) => `<li class="rate__slide${clone ? ' glide__slide--clone' : ''}"><div class="rate-card-content card-container"><div class="pt-3 px-3"><h4 class="rate-title">${slide.title}</h4> ${slide.popular ? '<span>MOST POPULAR</span> ' : ''}${slide.description ? `<p class="rate-description shorten-description">${slide.description}</p> ` : ''}${slide.policy ? `<div class="taxes-fees-label mb-1">${slide.policy}</div> ` : ''}${fee} <div class="taxes-fees-label mb-3 d-none" hidden>Taxes and all fees included</div></div><div class="p-3 rate-details dark-bg"><div data-testid="ratedetails" class="sc-bf960ec3-0"><div class="rate-details-wrapper"><div class="rate-name-wrapper"><span class="rate-name">Member Rate</span></div> <div class="price">${slide.nightly}USD Avg / Night</div> <div>${slide.total} Total Per Room</div></div></div> <button type="button">Select</button></div></div></li>`;
const v2Card = (name: string, nightly: number, total: number, slides: Slide[] | null) => `<div class="sc-8ed08ba5-1 knfsLD mb-4 drop-shadow false" data-testid="RateCardV2"><div class="d-flex flex-column flex-md-row"><div data-testid="RoomImageCarousel"></div><div class="room-desc"><div class="room-inline-name-link"><h3 class="standard room-name">${name}</h3> <a class="room-detail-link">Room Details</a></div> <div data-testid="ratedetails"><div class="rate-details-wrapper"><div class="d-flex rate-card"><div class="rate-details"><span class="rate-from">Rates from</span> <div class="price">${nightly}USD Avg / Night</div> ${fee} <div>${total} Total Per Room</div></div> <button type="button" class="ml-2 p-3 btn-container" data-testid="rate-button">${slides ? 'Hide Rates' : 'View Rates'}</button></div></div></div></div></div><div class="rate-card collapsed">${slides ? `<ul>${slides.map(slide => slideHtml(slide)).join('')}${slides[0] ? slideHtml(slides[0], true) : ''}</ul>` : ''}</div></div>`;
const v2Rooms = [{name: 'Deluxe Guest room, 2 Queen, Corner room', nightly: 193, total: 579}, {name: 'Guest room, 1 King', nightly: 193, total: 579}];
const v2Page = (o: {checked?: boolean; header?: string; hotel?: string} = {}) => liveRoomsPage([], {header: o.header, extra: `<h3 class="hotel-name mb-3">${o.hotel ?? jw.name}</h3>`}).replace(/<input type="checkbox" id="Showwithtaxesandfees"[^>]*><label[^>]*>Show with taxes and fees<\/label>/, `<fieldset class="full-price-input" data-testid="book-Checkbox"><input type="checkbox" class="custom_click_track" data-testid="showFullPrice"${o.checked ? ' checked' : ''}><label>Show with taxes and fees</label></fieldset>`).replace('<div data-testid="roomdetails"></div>', `<div data-testid="roomdetails"><section data-testid="ratelist">${v2Rooms.map(room => v2Card(room.name, room.nightly, room.total, null)).join('')}</section></div>`);
// reloads the same bare room URL in the site's (session-wide) points mode, its checkbox then rendered checked.
const taxed = (total: number) => Math.round(total * 1.15), nightlyOf = (total: number) => Math.floor(total / 3);
const policies: Record<string, string> = {
    'Flexible Rate': 'You may cancel your reservation for no charge until 11:59 PM hotel time on Saturday, November 21, 2026 (2 days before arrival).',
    'Semi-Flexible Rate': 'Cancel for no charge before 20 November, 2026. A fee of one night applies after that date.',
};
const modalLink = '<a class="ml-1 rate-detail-icon" data-testid="rate-modal" aria-label="Rate Details" role="button"></a>';
const modeSlide = (slide: Slide, taxes: boolean) => slideHtml(taxes ? {...slide, total: taxed(slide.total), nightly: nightlyOf(taxed(slide.total))} : slide).replace('<span class="rate-name">Member Rate</span>', `<span class="rate-name">Member Rate</span>${modalLink}`);
const modeCard = (name: string, total: number, slides: Slide[] | null, taxes: boolean) => {
    const shown = taxes ? taxed(total) : total;
    const html = v2Card(name, nightlyOf(shown), shown, null);
    return slides ? html.replace('>View Rates<', '>Hide Rates<').replace('<div class="rate-card collapsed"></div>', `<div class="rate-card collapsed"><ul>${slides.map(slide => modeSlide(slide, taxes)).join('')}</ul></div>`) : html;
};
interface PointsSlide {title: string; offer: string}
const pointsSlides: PointsSlide[] = [{title: 'Flexible Rate', offer: '<span class="rate-name">Member Rate</span> <div class="price">45,000 Points / Night</div> <div>90,000 Points / Stay</div>'}, {title: 'Points + Cash', offer: '<span class="rate-name">Member Rate</span> <div class="price">30,000 Points + 120 USD / Night</div>'}];
/** Live 2026-10-20 points-mode slides (Le Méridien Tampa): the reward's own cancellation line and a daily destination-fee label. */
const observedPointsSlides = [
    '<li class="rate__slide glide__slide--active"><div class="rate-card-content card-container rate-card-border"><div class="pt-3 px-3"><div class="d-flex align-items-center mb-2"><h4 class="title-name mb-0">Redemption</h4></div><p class="rate-description"></p><div class="taxes-fees-label mb-1"><span class="icon-check mr-1"></span>Free cancellation before or on Nov 20, 2026</div><div class="taxes-label mb-1 mb-3">30 USD daily Destination Fee</div></div><div class="d-flex flex-column-reverse"><div class="p-3 rate-details dark-bg"><div class="rate-details-wrapper"><div class="rate-name-wrapper"><span class="rate-name">Member Rate</span>' + modalLink + '</div> <span class="d-flex flex-wrap"><span class="points d-flex align-items-baseline"><span>109,000</span> <div class="avg-per-night pl-1"><span class="t-capitalize">Points / Stay</span></div></span></span></div></div> <div class="d-flex"><button type="button">Select</button></div></div></div></li>',
    '<li class="rate__slide"><div class="rate-card-content"><div class="pt-3 px-3"><h4 class="title-name mb-0">Flexible Rate</h4> <p class="rate-description shorten-description"></p><div class="taxes-label mb-1 mb-3">Includes 30 USD Destination Fee</div></div><div class="p-3 rate-details dark-bg"><div class="rate-details-wrapper"><span class="rate-name">Member Rate</span>' + modalLink + ' <div class="price">318USD Avg / Night</div> <div class="avg-per-night">636 Total Per Room</div></div> <button type="button">Select</button></div></div></li>',
];
const pointsCard = (name: string, open: boolean, observed: boolean | 'cash-only' = false) => `<div class="mb-4" data-testid="RateCardV2"><div class="room-desc"><h3 class="standard room-name">${name}</h3> <div data-testid="ratedetails"><span class="rate-from">Rates from</span> <div class="price">45,000 Points / Night</div> <button type="button" data-testid="rate-button">${open ? 'Hide Rates' : 'View Rates'}</button></div></div><div class="rate-card collapsed">${open ? `<ul>${observed === 'cash-only' ? observedPointsSlides[1] : observed ? observedPointsSlides.join('') : pointsSlides.map(slide => `<li class="rate__slide"><div class="rate-card-content"><h4 class="title-name">${slide.title}</h4> <div class="rate-details">${slide.offer} ${modalLink}</div> <button type="button">Select</button></div></li>`).join('')}</ul>` : ''}</div></div>`;
interface ModeSite {points: boolean; taxClicks: number; dialogs: number; updates: number; dialogRooms: string[]}
/** `slides`: the cash card's rates; `observedPoints`: the live points slides; `wrap`: live page chrome — a page-wide
 * wrapper whose class contains "modal" and the "Room selected!" flyout (role=dialog), both open all the time. */
const modeSite = (o: {taxes?: 'react' | 'inert'; points?: boolean; slides?: Slide[]; observedPoints?: boolean | 'cash-only'; wrap?: boolean; noPointsBox?: boolean; unsettled?: boolean; loadingMs?: number} = {}) => {
    const state: ModeSite = {points: o.points ?? false, taxClicks: 0, dialogs: 0, updates: 0, dialogRooms: []};
    const router = site([jw], href => href.includes('/search/availabilityCalendar.mi') ? {redirect: bareRooms}
        : href === bareRooms ? {html: o.noPointsBox ? v2Page().replace(/<input id="b6733e53"[^>]*>/, '') : state.points ? v2Page().replace('role="checkbox">', 'role="checkbox" checked>').replace(/<section data-testid="ratelist">.*<\/section>/, `<section data-testid="ratelist">${v2Rooms.map(room => pointsCard(room.name, false)).join('')}</section>`) : v2Page(), setup: (page: Page, s) => {
            const doc = page.win.document, points = state.points;
            let taxes = false;
            if (o.wrap) doc.body.innerHTML = `<div class="brand-css aem-modal-root">${doc.body.innerHTML}<div role="dialog" aria-label="showNRPRlmFlyoutModal" class="flyout-scroll-showNRPRlmFlyoutModal">Room selected! Your Room Image Coming Soon</div></div>`;
            const render = (card: Element, index: number, open: boolean) => { card.outerHTML = points ? pointsCard(v2Rooms[index]!.name, open, o.observedPoints) : modeCard(v2Rooms[index]!.name, v2Rooms[index]!.total, open ? o.slides ?? observedSlides : null, taxes); };
            doc.addEventListener('click', event => {
                const target = event.target as HTMLElement, cards = [...doc.querySelectorAll('[data-testid="RateCardV2"]')];
                const rateButton = target.closest('[data-testid="rate-button"]'), modal = target.closest('[data-testid="rate-modal"]');
                if (rateButton) {
                    const card = rateButton.closest('[data-testid="RateCardV2"]')!;
                    setTimeout(() => render(card, cards.indexOf(card), true), 30);
                    // `unsettled`: the expanded card's rates keep changing, so no two reads agree.
                    let tick = 0;
                    if (o.unsettled) page.win.setInterval(() => { const price = doc.querySelector('li.rate__slide .price'); if (price) price.textContent = `${200 + ++tick}USD Avg / Night`; }, 5);
                }
                else if (modal) {
                    const title = modal.closest('li')!.querySelector('h4')!.textContent!;
                    state.dialogs++; state.dialogRooms.push(modal.closest('[data-testid="RateCardV2"]')!.querySelector('h3')!.textContent!);
                    setTimeout(() => doc.body.insertAdjacentHTML('beforeend', `<div role="dialog" aria-modal="true" class="rate-modal-dialog"><h2>Rate Details</h2><h3>Cancellation Policy</h3><p>${policies[title] ?? 'Please contact the hotel for cancellation details.'}</p><button type="button" aria-label="Close">x</button></div>`), 20);
                } else if (target.closest('.rate-modal-dialog button')) setTimeout(() => doc.querySelector('.rate-modal-dialog')?.remove(), 20);
                else if (target.matches('[data-testid="showFullPrice"]')) {
                    state.taxClicks++;
                    // React keeps `checked` as a property: the attribute never appears.
                    if (o.taxes !== 'inert') setTimeout(() => { taxes = true; [...doc.querySelectorAll('[data-testid="RateCardV2"]')].forEach((card, i) => render(card, i, card.querySelector('[data-testid="rate-button"]')!.textContent === 'Hide Rates')); }, 40);
                } else if (target.matches('button.new-edit-button')) setTimeout(() => doc.querySelector('.search-header')!.insertAdjacentHTML('beforeend', '<button type="button" class="m-button-primary update-search">Update</button>'), 20);
                else if (target.matches('button.update-search')) { state.updates++; state.points = (doc.querySelector('input[name="useRewardsPoints"]') as HTMLInputElement).checked; s.navigate(page.tab, bareRooms, 30, o.loadingMs); }
            });
        }} : null);
    return {router, state};
};
// checkboxes (book-Checkbox) before the tax control.
const manyRooms = (n: number) => Array.from({length: n}, (_, i) => ({name: `Room type ${i + 1}, 1 King`, nightly: 193 + i, total: 579 + 3 * i}));
const shell = '<div class="sc-8ed08ba5-1 knfsLD mb-4 drop-shadow lazy" data-testid="RateCardV2"></div>';
const allSite = (o: {rooms: number; renderedCards?: number; accordion?: boolean; reloadOnce?: boolean; filters?: boolean; checked?: boolean}) => {
    const rooms = manyRooms(o.rooms), state = {scrolls: 0, loads: 0, clicks: 0};
    const filters = o.filters ? ['BED041Sofa bed', 'BED0021 King Bed', 'BED0082 Queen Beds', 'BED0031 Double'].map((label, i) => `<fieldset data-testid="book-Checkbox"><input type="checkbox" id="bed${i}"><label for="bed${i}">${label}</label></fieldset>`).join('') : '';
    const page = () => v2Page({checked: o.checked}).replace(/<section data-testid="ratelist">.*<\/section>/, `<section data-testid="ratelist">${rooms.map((room, i) => i < (o.renderedCards ?? o.rooms) ? v2Card(room.name, room.nightly, room.total, null) : shell).join('')}</section>`).replace('<fieldset class="full-price-input"', `${filters}<fieldset class="full-price-input"`);
    const router = site([jw], href => href.includes('/search/availabilityCalendar.mi') ? {redirect: bareRooms}
        : href === bareRooms ? {html: page(), setup: (p: Page, s) => {
            state.loads++;
            if (o.reloadOnce && state.loads === 1) { s.navigate(p.tab, bareRooms, 40); return; }
            const doc = p.win.document, cards = () => [...doc.querySelectorAll('[data-testid="RateCardV2"]')];
            p.win.Element.prototype.scrollIntoView = function (this: Element) {
                const index = cards().indexOf(this);
                if (index < 0 || this.textContent) return;
                state.scrolls++;
                setTimeout(() => { this.outerHTML = v2Card(rooms[index]!.name, rooms[index]!.nightly, rooms[index]!.total, null); }, 20);
            };
            doc.addEventListener('click', event => {
                const button = (event.target as HTMLElement).closest('[data-testid="rate-button"]');
                if (!button) return;
                state.clicks++;
                const card = button.closest('[data-testid="RateCardV2"]')!, index = cards().indexOf(card), open = button.textContent === 'View Rates';
                setTimeout(() => {
                    if (o.accordion && open) cards().forEach((other, i) => { if (i !== index && other.querySelector('[data-testid="rate-button"]')?.textContent === 'Hide Rates') other.outerHTML = v2Card(rooms[i]!.name, rooms[i]!.nightly, rooms[i]!.total, null); });
                    cards()[index]!.outerHTML = v2Card(rooms[index]!.name, rooms[index]!.nightly, rooms[index]!.total, open ? observedSlides : null);
                }, 30);
            });
        }} : null);
    return {router, state, rooms};
};

const room0 = v2Rooms[0]!.name, room1 = v2Rooms[1]!.name;
const rateRows = (page: RoomPageRead & {status: 'read'}) => page.rates.map(rate => [rate.label, rate.qualifier, rate.amount.amount, rate.amount.label, rate.payment]);
test('rooms: only the named card is expanded; with taxes shown its every rate is a complete total', async t => {
    const {router, state} = modeSite({taxes: 'react'});
    const [page] = await rooms(t, router, [room1]);
    const shown = read(page);
    assert.equal(state.taxClicks, 1);
    assert.deepEqual(rateRows(shown), observedSlides.map(slide => [slide.description ? `${slide.title} (${slide.description})` : slide.title, 'Member Rate; cash', String(taxed(slide.total)), 'complete total verified', 'cash']));
    assert.match(shown.rates[0]!.amount.unit, /^Total Per Room \(\d+USD Avg \/ Night\)$/);
    assert.equal(shown.summary, '4 rates (cash); cash totals include taxes and fees.');
});
test('rooms: a taxes click the page never reacts to leaves the totals as listed', async t => {
    const {router, state} = modeSite({taxes: 'inert'});
    const shown = read((await rooms(t, router, [room0]))[0]);
    assert.equal(state.taxClicks, 1);
    assert.deepEqual(shown.rates.map(rate => [rate.amount.amount, rate.amount.taxes, rate.amount.label]), observedSlides.map(slide => [String(slide.total), 'taxes and fees not shown', 'as listed']));
});
test('rooms: points through the site\'s own Use Points/Awards switch after cash; the live points slide is a reward, its cash slide is not', async t => {
    const {router, state} = modeSite({taxes: 'react', observedPoints: true});
    const shown = read((await rooms(t, router, [room0], ['cash', 'points']))[0]);
    assert.equal(state.updates, 1); assert.equal(state.points, true);
    const points = shown.rates.filter(rate => rate.payment === 'points');
    // The daily destination-fee label is no cash part of the reward (live 2026-10-20); the cash slide in points mode is left out.
    assert.deepEqual(points.map(rate => [rate.label, rate.amount.amount, rate.amount.unit, rate.amount.label, rate.cancellation]), [['Redemption', '109,000', 'Points / Stay', 'cash taxes/fees unverified', 'Free cancellation before or on Nov 20, 2026']]);
});
// Live 2026-10-21 19:29 (Element and Aloft Miami Brickell, cash+points): only "N rates (cash)" was printed,
// nothing about points. The points page listed the named card with cash slides only (the reader drops each).
test('rooms: a points page whose named card lists no points-priced slide says "no points rates listed"', async t => {
    const {router, state} = modeSite({taxes: 'react', observedPoints: 'cash-only'});
    const shown = read((await rooms(t, router, [room0], ['cash', 'points']))[0]);
    assert.equal(state.updates, 1); assert.equal(state.points, true);
    assert.deepEqual([...new Set(shown.rates.map(rate => rate.payment))], ['cash']);
    assert.equal(shown.summary, '4 rates (cash); cash totals include taxes and fees; no points rates listed.');
});
test('rooms: a points switch that does not run keeps the cash rates and says points were not read', async t => {
    const {router, state} = modeSite({taxes: 'react', noPointsBox: true});
    const shown = read((await rooms(t, router, [room0], ['cash', 'points']))[0]);
    assert.equal(state.updates, 0);
    assert.equal(shown.rates.length, observedSlides.length);
    assert.equal(shown.summary, '4 rates (cash); cash totals include taxes and fees; points not read: the room page did not switch to points (points-control-unverified).');
});
// Live 2026-10-21: after Edit → Use Points/Awards → Update the tab loaded rateListMenu.mi with ready=loading
// and no document; the old document's reads then refused (document-changed, then internal-error), which
// failed the whole provider as UNEXPECTED_RESPONSE.
test('rooms: the points Update navigates with no document for a while; the points are read from the next room document', async t => {
    const {router, state} = modeSite({taxes: 'react', observedPoints: true, loadingMs: 200});
    const shown = read((await rooms(t, router, [room0], ['cash', 'points']))[0]);
    assert.equal(state.updates, 1); assert.equal(state.points, true);
    assert.deepEqual([...new Set(shown.rates.map(rate => rate.payment))], ['cash', 'points']);
    assert.equal(shown.complete, undefined);
});
test('rooms: a refusal during the points switch keeps the cash rates; points not read, incomplete, never a provider failure', async t => {
    const {router, state} = modeSite({taxes: 'react', observedPoints: true});
    const shown = read((await rooms(t, router, [room0], ['cash', 'points'], [], site => {
        const dispatch = site.dispatch.bind(site);
        // The switch's first checkbox read is refused as the live departed document was.
        site.dispatch = async (method, params) => {
            if (method === 'dom.read' && params.selector === 'input[name="useRewardsPoints"]' && params.fields.includes('tag')) throw Object.assign(new Error('refused'), {code: 'internal-error'});
            return dispatch(method, params);
        };
    }))[0]);
    assert.equal(state.updates, 0);
    assert.equal(shown.rates.length, observedSlides.length);
    assert.equal(shown.complete, false);
    assert.equal(shown.summary, '4 rates (cash); cash totals include taxes and fees; points not read: the room page did not switch to points (internal-error).');
});
test('rooms: a page left in points mode reads its points first, then switches to cash once', async t => {
    const {router, state} = modeSite({taxes: 'react', points: true, observedPoints: true});
    const shown = read((await rooms(t, router, [room0], ['cash', 'points']))[0]);
    assert.equal(state.updates, 1); assert.equal(state.points, false);
    assert.deepEqual([...new Set(shown.rates.map(rate => rate.payment))], ['points', 'cash']);
});
test('rooms verify: the saved rates stand; only the rate\'s own Rate Details dialog is read and closed again', async t => {
    const {router, state} = modeSite({taxes: 'react', wrap: true});
    const flexible = {label: 'Flexible Rate', qualifier: 'Member Rate; cash', amount: {amount: '0', unit: '', label: 'as listed'}, ref: {mode: 'cash', slide: 0, title: 'Flexible Rate', audience: 'Member Rate', description: null}} as Rate;
    const shown = read((await rooms(t, router, [room0], ['cash', 'points'], [flexible]))[0]);
    assert.equal(state.dialogs, 1); assert.equal(state.taxClicks, 0); assert.equal(state.points, false, 'no points mode for a cash rate');
    assert.equal(shown.summary, 'Saved listing.'); assert.deepEqual(shown.rates, [flexible]);
    assert.deepEqual(shown.verified, [`Rate Details: ${policies['Flexible Rate']}`]);
});
test('rooms: another header stay or a different hotel named on the page is not read', async t => {
    for (const o of [{header: 'STAY DATES (3 NIGHTS) Tue, Nov 24Fri, Nov 27'}, {header: 'STAY DATES (2 NIGHTS) Mon, Nov 23Thu, Nov 26'}, {hotel: 'Courtyard Miami Downtown'}]) {
        const router = site([jw], href => href.includes('/search/availabilityCalendar.mi') ? {redirect: bareRooms} : href === bareRooms ? {html: v2Page(o)} : null);
        assert.deepEqual(await rooms(t, router, [room0]), [{status: 'not read', reason: 'the room page did not show the requested stay'}], JSON.stringify(o));
    }
});
test('rooms: a lazy card is scrolled into view and read; a name the page no longer lists is reported with the listed ones', async t => {
    const {router, rooms: all} = allSite({rooms: 4, renderedCards: 2});
    const [lazy, gone] = await rooms(t, router, [all[3]!.name, 'Penthouse, 1 King']);
    assert.equal(read(lazy).rates.length, observedSlides.length);
    assert.deepEqual(gone, {status: 'no longer listed', listed: all.map(room => room.name)});
});
test('rooms: a page that keeps one card open at a time still reads every named card', async t => {
    const {router, rooms: all} = allSite({rooms: 3, accordion: true});
    for (const page of await rooms(t, router, all.map(room => room.name))) assert.equal(read(page).rates.length, observedSlides.length);
});

/** Each verify rate of room `name`: the saved Flexible Rate as an earlier rooms read listed it. */
const flexibleOf = () => ({label: 'Flexible Rate', qualifier: 'Member Rate; cash', amount: {amount: '0', unit: '', label: 'as listed'}, ref: {mode: 'cash', slide: 0, title: 'Flexible Rate', audience: 'Member Rate', description: null}} as Rate);
/** One connector timeout (the site's dispatch refusing a call) on the first call `when` matches. */
const timeoutOnce = (when: (method: string, params: any) => boolean) => (site: FakeMarriottSite) => {
    const dispatch = site.dispatch.bind(site);
    let done = false;
    site.dispatch = (async (method: any, params: any) => { if (!done && when(method, params)) { done = true; throw {code: 'timeout'}; } return dispatch(method, params); }) as typeof site.dispatch;
};
test('rooms verify: two rooms showing the same rate each open their own Rate Details', async t => {
    const {router, state} = modeSite({taxes: 'react'});
    const shown = await rooms(t, router, [room0, room1], ['cash'], [[], [flexibleOf()]]);
    assert.deepEqual(state.dialogRooms, [room1]);
    assert.deepEqual(read(shown[1]).verified, [`Rate Details: ${policies['Flexible Rate']}`]);
});
test('rooms: a card read cut by its page step is timed out, never "no longer listed": not saved and retried with a longer step', async t => {
    const {router} = modeSite({taxes: 'react'});
    // The first read of the room cards after the taxes toggle runs into its timeout.
    let reads = 0;
    const shown = await rooms(t, router, [room0], ['cash'], [], timeoutOnce((method, params) => method === 'dom.read' && String(params.selector).includes('li.rate__slide') && ++reads === 1));
    assert.deepEqual(shown, [{status: 'not read', reason: timedOutReason(), timedOut: true}]);
    const f = layerFixture(t);
    await f.search();await f.open(['Alpha']);
    f.pages.rooms = () => shown;
    const text = renderLayer('rooms', await f.rooms([{hotel: 'Alpha', room: 'King'}]));
    assert.match(text, /Retry: npm run hotel -- rooms --source ihg --profile synthetic --page-timeout 40 /);
    assert.equal((await f.rooms([{hotel: 'Alpha', room: 'King'}]))[0]!.parts[0]!.cached, false);
});
test('rooms verify: a later pair timing out keeps the finished Rate Details of the earlier pair', async t => {
    const {router, state} = modeSite({taxes: 'react'});
    const shown = await rooms(t, router, [room0, room1], ['cash'], [[flexibleOf()], [flexibleOf()]], timeoutOnce((method, params) => method === 'dom.read' && state.dialogs === 1 && String(params.selector).includes('rate-modal')));
    assert.deepEqual(state.dialogRooms, [room0]);
    const [first, second] = shown.map(read);
    assert.deepEqual([first!.verified, first!.complete, first!.timedOut], [[`Rate Details: ${policies['Flexible Rate']}`], undefined, undefined]);
    assert.deepEqual([second!.verified, second!.complete, second!.timedOut], [[`Rate Details not read: ${timedOutReason()}.`], false, true]);
});
test('search: the results readiness wait follows the page timeout; past it the stay is timed out, not a changed site', async t => {
    // Scaled down: the results render 4 s after the page loads, past a 2.5 s default step, within a 9 s one (less the snapshot reserve).
    const delayed = (href: string) => href.startsWith(directHref) ? {html: `<header>${header()}</header><main></main>`, setup: (page: Page) => { setTimeout(() => { try { page.win.document.body.innerHTML = resultsPage([jw]); } catch { /* closed */ } }, 4000); }} : {html: '<main></main>'};
    const search = async () => {
        const f = await marriottEngineFixture(t, delayed);
        return marriottLayers.search({profile: 'personal', query, payments: ['cash']}, {connector: {assertWorker: noGate, sessions: f.sessions, connect: f.siteConnect, marriottTiming: {...fastTiming, shortShellMs: undefined}}});
    };
    shortPages(t, 2500);
    await assert.rejects(search(), (error: any) => error.code === 'HOTEL_PAGE_TIMEOUT' && error.step === 'marriott-public-timeout');
    pageSeams.stepMs = 9000;
    assert.deepEqual((await search()).hotels.map(hotel => hotel.name), [jw.name]);
});

test('rooms verify: a saved rate after a timed-out card read stays timed out and incomplete, never "no longer listed"', async t => {
    const {router, state} = modeSite({taxes: 'react'});
    let reads = 0;
    const [page] = await rooms(t, router, [room0], ['cash'], [flexibleOf()], timeoutOnce((method, params) => method === 'dom.read' && String(params.selector).includes('li.rate__slide') && ++reads === 1));
    assert.equal(state.dialogs, 0);
    const shown = read(page);
    assert.deepEqual([shown.verified, shown.complete, shown.timedOut], [[`Rate Details not read: ${timedOutReason()}.`], false, true]);
    const f = layerFixture(t);
    await f.search();await f.open(['Alpha']);
    f.pages.rooms = () => [page!];
    assert.match(renderLayer('rooms', await f.rooms([{hotel: 'Alpha', room: 'King'}])), /Retry: .* --page-timeout /);
    assert.equal((await f.rooms([{hotel: 'Alpha', room: 'King'}]))[0]!.parts[0]!.cached, false);
});
test('rooms: an expanded card that cannot settle before the page step ends is timed out', async t => {
    // A 5.5 s page step: room for the View Rates click (4 s), but the 5 s settle allowance is cut by the step's end.
    shortPages(t, 5500);
    const {router} = modeSite({taxes: 'inert', unsettled: true});
    const [page] = await rooms(t, router, [room0]);
    assert.equal(page!.status, 'not read');
    assert.deepEqual(page!.status === 'not read' && [page!.timedOut, page!.reason.includes(`cash not read: ${timedOutReason()}`)], [true, true]);
});
