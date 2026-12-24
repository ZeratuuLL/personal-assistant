import {HotelError} from '../../../errors.js';
import type {LayerQuery} from '../../../layers/request.js';
import {chooseDestination, type IhgConfiguration} from '../home.js';
import {primitiveCode, type IhgPage, type IhgTab} from './session.js';

/** IHG's public home page over primitives: its configuration snapshot (readable page values in
 * browser-policy/sources/ihg.json) and the destination lookup (the `ihg.destinations` request rule; the
 * page's API key is a bind-only page value the extension attaches and never returns). */
const privateText = /[\x00-\x1f\x7f<>]|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|authorization|password|passcode|credential|username)\s*[:=]/i;
export const configurationText = (value: unknown, max: number): string | null => {
    if (typeof value !== 'string') return null;
    const text = value.normalize('NFKC').replace(/\s+/g, ' ').trim();
    return text.length > 0 && text.length <= max && !privateText.test(text) ? text : null;
};
const fields = [['brand', 32], ['language', 16], ['country', 16], ['locale', 32]] as const;
/** The configuration snapshot once every field reads valid; `pending` while any is still absent. */
export function configurationOf(values: Record<string, unknown>): IhgConfiguration | 'pending' | 'invalid' {
    const out: Record<string, string> = {};
    for (const [name, max] of fields) {
        const value = values[name];
        if (value === undefined || value === null || typeof value === 'string' && !value.trim()) return 'pending';
        const text = configurationText(value, max);
        if (text === null) return 'invalid';
        out[name] = text;
    }
    return out as unknown as IhgConfiguration;
}
async function readConfiguration(page: IhgPage, document: string, waitMs: number): Promise<IhgConfiguration | undefined> {
    const end = Date.now() + waitMs;
    while (Date.now() < end) {
        const values: Record<string, unknown> = {};
        for (const [name] of fields) {
            try { values[name] = (await page.call('page.value', {document, path: ['IHG_Page', 'Data', name]})).value; }
            catch (error) { if (primitiveCode(error) !== 'invalid-input') throw error; values[name] = undefined; }
        }
        const config = configurationOf(values);
        if (config === 'invalid') return undefined;
        if (config !== 'pending') return config;
        await page.pause(250);
    }
    return undefined;
}
export const destinationsUrl = (destination: string, chainCode: string) => {
    const url = new URL('https://apis.ihg.com/locations/v1/destinations');
    url.searchParams.set('destination', destination); url.searchParams.set('chainCode', chainCode);
    return url.href;
};
/** The public home page, loaded on the tab, with its configuration snapshot. */
async function ihgPrimitiveHome(page: IhgPage, tab: IhgTab): Promise<{document: string; configuration: IhgConfiguration}> {
    const document = await tab.open(page, 'https://www.ihg.com/');
    const configuration = await readConfiguration(page, document, 10000);
    if (!configuration) throw new HotelError('SITE_CHANGED', 'ihg-layer-home-configuration');
    return {document, configuration};
}
/** The site's label for the requested destination, from the public home page's lookup. */
export async function ihgPrimitiveDestination(page: IhgPage, tab: IhgTab, query: Pick<LayerQuery, 'destination'>): Promise<string> {
    const {document: root, configuration: home} = await ihgPrimitiveHome(page, tab);
    const record = await page.call('request.send', {document: root, rule: 'ihg.destinations', url: destinationsUrl(query.destination, home.brand), method: 'GET', maxBodyBytes: 128 * 1024});
    let tree: unknown, json = false;
    if (record.complete && record.chunk !== null) { try { tree = JSON.parse(record.chunk); json = true; } catch { json = false; } }
    const selected = chooseDestination({status: record.status, json, complete: record.complete && !record.truncated, tree}, query.destination);
    if ('failure' in selected) {
        if (selected.failure !== 'ambiguous') throw new HotelError(selected.failure === 'access-denied' ? 'ACCESS_DENIED' : 'SITE_CHANGED', 'ihg-layer-destination');
        const error = new HotelError('DESTINATION_AMBIGUOUS', 'ihg-layer-destination');
        if (selected.suggestions?.length) { error.choices = [...selected.suggestions]; error.message += ' Offered choices: ' + selected.suggestions.join(' | ') + '.'; }
        throw error;
    }
    return selected.label;
}
