/** Fare panels that cannot be read (live 2026-12-27: one First panel in twelve lost the whole search).
 * Which failures of one panel may be passed over, with its cell labelled as not read, and how long a
 * search waits for such panels. Shared by both Delta flows. */
import {deltaCabinProducts, type DeltaCellNotRead, type DeltaDomCabin, type DeltaDomFare, type DeltaDomPageResult, type DeltaDomProduct, type DeltaDomSearchFailure} from './dom-protocol.js';
import type {El} from './dom.js';

/** Closed: each says only that one flight's own drawer did not show what was expected, and is found after
 * that same look has checked the page's query, list and currency. Everything else stops the search. */
const passedOver: ReadonlySet<DeltaDomSearchFailure> = new Set<DeltaDomSearchFailure>(['fare-panel-family', 'fare-panel-skeleton', 'fare-panel-list-absent', 'fare-panel-list-hidden',
    'fare-panel-list-multiple', 'fare-panel-item-count', 'fare-panel-card-count', 'fare-panel-item-host', 'fare-panel-item-card', 'fare-panel-host-containment']);
export const panelPassedOver = (reason: DeltaDomSearchFailure): boolean => passedOver.has(reason);

/** One unchanged state this long means the panel will not become readable. In every trace up to 2026-12-27
 * the longest wait that ended in a readable panel was 1.3 s (99 waits, median 0.3 s). */
export const panelSettledMs = 5000;
/** What all unread panels of one search may take together; after that each panel still gets the least time. */
export const panelsTotalMs = 20000, panelLeastMs = 2000;

export class PanelClock {
    private spent = 0; private started = 0; private since = 0; private state: string | undefined;
    private left(most: number): number { return Math.max(panelLeastMs, Math.min(most, panelsTotalMs - this.spent)); }
    /** A panel's read starts now: when it ends at the latest, whatever the panel shows. */
    start(now: number): number { this.started = now; this.state = undefined; return now + this.left(panelsTotalMs); }
    /** Whether the panel has now shown this one state for as long as it may. */
    settled(state: string, now: number): boolean {
        if (state !== this.state) { this.state = state; this.since = now; }
        return now - this.since >= this.left(panelSettledMs);
    }
    /** The panel was not read: its time counts for the search. */
    unread(now: number): void { this.spent += Math.max(0, now - this.started); }
}

/** The failure of a capture that asked for `asked` cells and read no fare in any of them: the last unread
 * cell's own reason. Undefined when one fare was read, sold out or not. */
export const nothingRead = (asked: number, read: number, unread: DeltaDomSearchFailure | undefined): DeltaDomSearchFailure | undefined =>
    asked > 0 && read === 0 ? unread ?? 'results-not-loaded' : undefined;

/** A card without controls whose heading is the short label "Basic", as read. `...Elsewhere`: a brand label or
 * sold-out marker that is not the heading's, or the "Sold Out" text's, own element. */
export interface BasicCard {family: string; at: number; cards: number; headings: number; headingVisible: boolean; headingChildren: number; headingDisabled: boolean;
    labelsElsewhere: number; soldOut: number; soldOutVisible: boolean; markersElsewhere: number; next: string[]}
/** Whether that card is the cabin's sold-out Basic fare: no fare to read, like any sold-out Basic. The families
 * are those where it was seen: Main, Comfort, and First (live 2026-12-28, eight flights). */
export const soldOutBasic = (card: BasicCard): boolean => ['Main', 'Comfort', 'First'].includes(card.family) && card.at === 0 && card.cards === 3 &&
    card.headings === 1 && card.headingVisible && card.headingChildren === 0 && card.headingDisabled && card.labelsElsewhere === 0 &&
    card.soldOut === 1 && card.soldOutVisible && card.markersElsewhere === 0 && card.next[0] === card.family + ' Classic' && card.next[1] === card.family + ' Extra';

/** What a panel with unrecognised cards still gives: the fares of the cards that name this cabin's family, but
 * only with the cabin's own fare among them. Without it nothing says that the drawer is this cell's. */
export const partialFares = (fares: DeltaDomFare[], own: DeltaDomProduct): DeltaDomFare[] | undefined => fares.some(f => f.product === own) ? fares : undefined;
/** The fares of a cell that may be the ones not read: `missing` named theirs without an amount; an unrecognised
 * card may be any fare of the cabin that no card names (any of them, where every one is named). */
export function unreadProducts(cabin: DeltaDomCabin, named: DeltaDomProduct[], missing: DeltaDomProduct[], unrecognised: boolean): DeltaDomProduct[] {
    const all = deltaCabinProducts(cabin, 'outbound'), left = all.filter(p => !named.includes(p));
    return all.filter(p => missing.includes(p) || unrecognised && (left.length ? left : all).includes(p));
}
/** One cell from the last look at its panel: its fares and what was not read, or the failure that stops the
 * search. Only a passed-over state of the panel itself leaves the cell unread. */
export function cellOutcome(look: DeltaDomPageResult, cabin: DeltaDomCabin, phase: 'outbound' | 'return'): {fares: DeltaDomFare[]; notRead?: DeltaCellNotRead} | {failure: DeltaDomSearchFailure} {
    if (look.state === 'fares') return look.unread ? {fares: look.fares, notRead: {cabin, products: look.unread, ...(look.fares.length ? {partial: true as const} : {})}} : {fares: look.fares};
    if (look.state === 'waiting' && look.reason && panelPassedOver(look.reason)) return {fares: [], notRead: {cabin, products: deltaCabinProducts(cabin, phase)}};
    return {failure: look.state === 'error' || look.state === 'waiting' && look.reason ? look.reason! : 'invalid-response'};
}
/** Selects one fare: undefined, or the answer that refused it, after which nothing more is clicked. A Basic
 * fare is acknowledged first, by at most one click on its own restriction box. Only a wait without a reason
 * says that the box was ticked already; one with a reason could not read the panel. The one selection that
 * follows rereads the panel and refuses an unacknowledged fare. */
export async function selectFare(product: DeltaDomProduct, call: (action: 'acknowledge-basic' | 'select') => Promise<DeltaDomPageResult>, settle: () => Promise<void>): Promise<DeltaDomPageResult | undefined> {
    if (product.endsWith(' Basic')) {
        const acknowledged = await call('acknowledge-basic');
        if (acknowledged.state === 'acted') await settle(); else if (acknowledged.state !== 'waiting' || acknowledged.reason) return acknowledged;
    }
    const selection = await call('select');
    return selection.state === 'acted' ? undefined : selection;
}
/** Why a fare could not be selected: the page's own reason. Only the page's own word for it says that the
 * fare is no longer offered; an answer without a reason does not. */
export const refusedSelection = (result: DeltaDomPageResult): DeltaDomSearchFailure =>
    result.state === 'error' || result.state === 'waiting' && result.reason ? result.reason! : 'invalid-response';
/** What a Basic fare's restriction box lets an action do. The fare was just read as available, so a box that
 * is not there, or is still not ticked at the selection, is a page not understood, never a fare that is gone. */
export const restrictionStep = (action: 'acknowledge-basic' | 'select', box: Pick<El, 'tag' | 'props'> | null): 'click' | 'ticked' | 'unrecognized' =>
    !box || box.tag !== 'input' || box.props.type !== 'checkbox' ? 'unrecognized' : box.props.checked === true ? 'ticked' : action === 'select' ? 'unrecognized' : 'click';
