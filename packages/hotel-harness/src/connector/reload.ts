import {ConnectorError} from './client.js';
import {pageStepMs} from './page-budget.js';

/** Live (IHG catalog read, Marriott shell wait): the connector refused `document-changed` on a
 * pinned results document whose URL the site rewrote in place. The worker keeps that binding's
 * last accepted href and re-runs the same rebase on every later read and attachment of that
 * Chrome document (tab.state then reports no document for it), so the harness can never
 * re-acquire the current document. A new document it can: this is the one shared rule.
 *
 * Once per search: `navigate` sends the owned tab to the registered results URL of the requested
 * stay (registered query keys only, which the lifecycle's routeAllowed admits for tab.navigate),
 * then `acquire` is the provider's own acquisition of a document other than the refused one, which
 * must verify the requested stay (destination, dates, guests) from that document's own URL and
 * returns null when it does not. Its window is one page step (20 s) or what is left, whichever is
 * shorter. Null: the caller fails exactly as it did before. No loop, no repeated navigation. */
export async function reloadResultsOnce<T>(navigate: () => Promise<unknown>, acquire: (windowMs: number) => Promise<T | null>, remainingMs: number): Promise<T | null> {
    if (remainingMs <= 0) return null;
    await navigate();
    return acquire(Math.max(1, Math.min(pageStepMs, remainingMs)));
}
/** The refusal shape this rule answers: a context change of the pinned document. */
export const inPlaceRefusal = (error: unknown): error is ConnectorError => error instanceof ConnectorError && error.code === 'document-changed';
