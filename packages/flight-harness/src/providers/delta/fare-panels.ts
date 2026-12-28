/** Fare panels that cannot be read (live 2026-12-27: one First panel in twelve lost the whole search).
 * Which failures of one panel may be passed over, with its cell labelled as not read, and how long a
 * search waits for such panels. Shared by both Delta flows. */
import type {DeltaDomSearchFailure} from './dom-protocol.js';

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
