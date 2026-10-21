import type {Handle} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {at, factOf, own, rebuildTree, rootKind, truncated, type ConnectorOperation, type Observation} from '../connector-observation.js';

/** IHG's public home page: its configuration snapshot, the destination lookup and the dated results and
 * rooms URLs the site builds from the label it resolved. */
export interface IhgConfiguration {brand: string; language: string; country: string; locale: string}
export interface IhgStay {destination: string; checkIn: string; checkOut: string; adults: number}
const privateText = /[\x00-\x1f\x7f<>]|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|authorization|password|passcode|credential|username)\s*[:=]/i;
const clean = (value: unknown, max: number): string | null => {
    if (typeof value !== 'string') return null;
    const text = value.normalize('NFKC').replace(/\s+/g, ' ').trim();
    return text.length > 0 && text.length <= max && !privateText.test(text) ? text : null;
};

/** Releases one private observation once its use is done; a failed use still releases. */
export async function consumed<T>(op: ConnectorOperation, result: Handle & {kind: 'private-result'}, use: () => T | Promise<T>): Promise<T> {
    let value: T;
    try { value = await use(); }
    catch (error) {
        if (!op.signal.aborted) await op.call('private.release', {result}).catch(() => undefined);
        throw error;
    }
    if (!op.signal.aborted) await op.call('private.release', {result});
    return value;
}

/** Polls the page configuration until its registered readiness fact is `ready` (absent values may
 * wait, an invalid snapshot fails at once); undefined when it is not ready within `waitMs`. */
export async function readConfiguration(op: ConnectorOperation, document: Handle & {kind: 'document'}, salt: string, waitMs: number, pause: (ms: number) => Promise<void>): Promise<IhgConfiguration | undefined> {
    const end = Date.now() + waitMs;
    while (Date.now() < end) {
        const read = await op.call('sdk.read', {document, operation: 'ihg.configuration', salt});
        const outcome = await consumed(op, read.result, (): IhgConfiguration | 'invalid' | undefined => {
            const readiness = factOf(read, 'config.readiness');
            if (readiness === 'invalid' || readiness === 'ready' && truncated(read)) return 'invalid';
            if (readiness !== 'ready') return undefined;
            const field = (name: string, max: number) => clean(at(rebuildTree(read), ['IHG_Page', 'Data', name]), max);
            const config = {brand: field('brand', 32), language: field('language', 16), country: field('country', 16), locale: field('locale', 32)};
            return Object.values(config).some(value => value === null) ? 'invalid' : config as IhgConfiguration;
        });
        if (outcome === 'invalid') return undefined;
        if (outcome) return outcome;
        await pause(250);
    }
    return undefined;
}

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
export function selectRootDestination(observation: Observation, destination: string): {label: string} | {failure: 'access-denied' | 'site-changed' | 'ambiguous'; suggestions?: string[]} {
    const status = factOf(observation, 'http.status');
    if (status === 403 || status === 429) return {failure: 'access-denied'};
    if (status !== 200 || truncated(observation) || factOf(observation, 'response.json') !== 'true') return {failure: 'site-changed'};
    const tree = rebuildTree(observation);
    if (rootKind(observation) !== 'array' || !Array.isArray(tree) || tree.length < 1 || tree.length > 50) return {failure: 'ambiguous'};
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
    for (const [k, v] of Object.entries({qDest: stay.destination, qCiD: day(stay.checkIn), qCoD: day(stay.checkOut), qCiMy: month(stay.checkIn), qCoMy: month(stay.checkOut), qAdlt: String(stay.adults), qRms: '1', qChld: '0', qRtP: '6CBARC'})) url.searchParams.set(k, v);
    if (code) url.searchParams.set('qSlH', code);
    return url.href;
};
/** `destination` is the site's resolved label. */
export const resultsUrl = (stay: IhgStay) => stayUrl('/hotels/us/en/find-hotels/hotel-search', stay);
export const roomUrl = (stay: IhgStay, code: string) => stayUrl('/hotels/us/en/find-hotels/select-roomrate', stay, code);
