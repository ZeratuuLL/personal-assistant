import {ConnectorError} from './client.js';
import {refusalDiagnostic} from '../../../browser-extension/src/hotel/connector/core-contract.js';
import {pageSeams} from './page-budget.js';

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
    return acquire(Math.max(1, Math.min(pageSeams.stepMs, remainingMs)));
}
/** The refusal shape this rule answers: a context change of the pinned document. */
export const inPlaceRefusal = (error: unknown): error is ConnectorError => error instanceof ConnectorError && error.code === 'document-changed';
/** The connector's value-free channel facts of a `document-changed` refusal, as one closed token
 * (empty without them): origin/path sameness, route before>after, fragment presence before>after,
 * and the added/removed query key NAMES (validated names only; `n` is the complete count). */
export function refusalChannelText(error: unknown): string {
    const d = error instanceof ConnectorError ? refusalDiagnostic(error.code, error.diagnostic) : undefined, c = d?.channel;
    const check = d?.pageCheck ? 'page-check-' + d.pageCheck : '';
    if (!c) return check;
    const yn = (v: boolean) => v ? 'yes' : 'no', keys = (names: string[], n: number) => (names.length ? names.join('+') : 'none') + '-n' + n;
    return `origin-same-${yn(c.originSame)}_path-same-${yn(c.pathSame)}_route-${c.routeBefore}>${c.routeAfter}_fragment-${yn(c.fragmentBefore)}>${yn(c.fragmentAfter)}`
        + `_added-${keys(c.keysAdded, c.keysAddedCount)}_removed-${keys(c.keysRemoved, c.keysRemovedCount)}` + (check ? '_' + check : '');
}
