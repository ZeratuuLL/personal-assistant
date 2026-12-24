
/** IHG's public home page: its configuration snapshot, the destination lookup and the dated results and
 * rooms URLs the site builds from the label it resolved. */
export interface IhgConfiguration {brand: string; language: string; country: string; locale: string}
export interface IhgStay {destination: string; checkIn: string; checkOut: string; adults: number}
const privateText = /[\x00-\x1f\x7f<>]|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|authorization|password|passcode|credential|username)\s*[:=]/i;
const own = (value: unknown, key: string): unknown => value !== null && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
const clean = (value: unknown, max: number): string | null => {
    if (typeof value !== 'string') return null;
    const text = value.normalize('NFKC').replace(/\s+/g, ' ').trim();
    return text.length > 0 && text.length <= max && !privateText.test(text) ? text : null;
};

const stateSpec = 'AL:Alabama,AK:Alaska,AZ:Arizona,AR:Arkansas,CA:California,CO:Colorado,CT:Connecticut,DE:Delaware,FL:Florida,GA:Georgia,HI:Hawaii,ID:Idaho,IL:Illinois,IN:Indiana,IA:Iowa,KS:Kansas,KY:Kentucky,LA:Louisiana,ME:Maine,MD:Maryland,MA:Massachusetts,MI:Michigan,MN:Minnesota,MS:Mississippi,MO:Missouri,MT:Montana,NE:Nebraska,NV:Nevada,NH:New Hampshire,NJ:New Jersey,NM:New Mexico,NY:New York,NC:North Carolina,ND:North Dakota,OH:Ohio,OK:Oklahoma,OR:Oregon,PA:Pennsylvania,RI:Rhode Island,SC:South Carolina,SD:South Dakota,TN:Tennessee,TX:Texas,UT:Utah,VT:Vermont,VA:Virginia,WA:Washington,WV:West Virginia,WI:Wisconsin,WY:Wyoming,DC:District of Columbia';
const stateNames = new Map(stateSpec.split(',').map(entry => { const separator = entry.indexOf(':'); return [entry.slice(0, separator).toLowerCase(), entry.slice(separator + 1).toLowerCase()] as const; }));
export function normalizedDestination(value: string): string | null {
    const parts = value.split(',').map(part => part.replace(/\s+/g, ' ').trim().toLowerCase());
    if (parts.some(part => !part)) return null;
    const countryKey = parts.at(-1)!.replace(/[.\s]/g, ''), usCountry = ['us', 'usa', 'unitedstates', 'unitedstatesofamerica'].includes(countryKey);
    if (usCountry) {
        parts[parts.length - 1] = 'united states';
        if (parts.length >= 2) { const state = stateNames.get(parts[parts.length - 2]!); if (state) parts[parts.length - 2] = state; }
    } else if (parts.length === 2) { const state = stateNames.get(parts[1]!); if (state) parts[1] = state; }
    return parts.join(', ');
}

/** The home page's destination lookup: the request text normalizes to exactly one offered label, or
 * to exactly one non-airport city label. Otherwise the offered labels are the suggestions. */
export type DestinationChoice = {label: string} | {failure: 'access-denied' | 'site-changed' | 'ambiguous'; suggestions?: string[]};
/** The same choice from a whole response: its status, whether it parsed as JSON and was read whole,
 * and the parsed value. */
export function chooseDestination(response: {status: number | undefined; json: boolean; complete: boolean; tree: unknown}, destination: string): DestinationChoice {
    const {status, tree} = response;
    if (status === 403 || status === 429) return {failure: 'access-denied'};
    if (status !== 200 || !response.complete || !response.json) return {failure: 'site-changed'};
    if (!Array.isArray(tree) || tree.length < 1 || tree.length > 50) return {failure: 'ambiguous'};
    const labels = tree.map(row => clean(own(row, 'clarifiedLocation'), 160));
    if (labels.some(label => label === null)) return {failure: 'site-changed'};
    const offered = labels as string[], normalized = normalizedDestination(destination), normalizedLabels = offered.map(normalizedDestination);
    if (normalized === null || normalizedLabels.some(label => label === null) || new Set(normalizedLabels).size !== normalizedLabels.length) return {failure: 'ambiguous', suggestions: offered};
    const exact = offered.filter((_, index) => normalizedLabels[index] === normalized), cities = offered.filter((label, index) => normalizedLabels[index]!.startsWith(normalized + ',') && !/airport/i.test(label));
    const matches = exact.length === 1 ? exact : cities;
    return matches.length === 1 ? {label: matches[0]!} : {failure: 'ambiguous', suggestions: offered};
}

const month = (date: string) => String(Number(date.slice(5, 7)) - 1).padStart(2, '0') + date.slice(0, 4);
const day = (date: string) => String(Number(date.slice(8)));
const stayUrl = (path: string, stay: IhgStay, code?: string): string => {
    const url = new URL(path, 'https://www.ihg.com');
    for (const [k, v] of Object.entries({qDest: stay.destination, qCiD: day(stay.checkIn), qCoD: day(stay.checkOut), qCiMy: month(stay.checkIn), qCoMy: month(stay.checkOut), qAdlt: String(stay.adults), qRms: '1', qChld: '0', qRtP: ihgResultsRatePlan})) url.searchParams.set(k, v);
    if (code) url.searchParams.set('qSlH', code);
    return url.href;
};
/** `destination` is the site's resolved label. */
export const resultsUrl = (stay: IhgStay) => stayUrl('/hotels/us/en/find-hotels/hotel-search', stay);
export const roomUrl = (stay: IhgStay, code: string) => stayUrl('/hotels/us/en/find-hotels/select-roomrate', stay, code);
/** The page's results rate plan, sent as `qRtP`. */
export const ihgResultsRatePlan = '6CBARC';
