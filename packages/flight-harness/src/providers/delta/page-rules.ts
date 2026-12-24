/** Delta page facts shared by the form, the results gate and the results parser. */
import type {DeltaDom} from './dom.js';

export const deltaOrigin = 'https://www.delta.com';
export const deltaPaths = {form: '/flightsearch/book-a-flight', outbound: '/flightsearch/search-results', return: '/flightsearch/search-results/return'} as const;
/** Delta's numbered service error, shown as leaf text anywhere on the page. */
export const providerErrorCode = /\bSFAF\d{3,12}\b/;
const leaves = 'p:not(:has(*)),span:not(:has(*)),div:not(:has(*))';

/** A visible leaf paragraph, span or div showing a Delta service error code. The scan reads at
 * most 500 leaves (a primitive read bound); Delta shows these codes on short error pages and
 * banners, which fit within it. */
export async function providerErrorShown(dom: DeltaDom): Promise<boolean> {
    const {rows} = await dom.scan(leaves, 512);
    return rows.some(e => e.visible && providerErrorCode.test(e.text));
}
/** Delta's date label in its own en-US wording, computed locally from an ISO date. */
export const dateText = (d: string, year = false) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US',
    {weekday: 'short', month: 'short', day: year ? '2-digit' : 'numeric', ...(year ? {year: 'numeric' as const} : {}), timeZone: 'UTC'});
export const dateLabel = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', {month: 'short', day: 'numeric', timeZone: 'UTC'});
