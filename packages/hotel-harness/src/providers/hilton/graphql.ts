import {randomUUID} from 'node:crypto';
import type {NetworkRecord} from '../../../../browser-extension/src/primitives/wire.js';
import {HotelError} from '../../errors.js';
import type {HiltonStay} from './rate-reads.js';
import {hiltonReadDocuments} from './requests.js';
import {classifyPage, samplePage} from './recognition.js';
import {primitiveCode, primitiveFailure, type HiltonTab} from './primitive-page.js';
import {settledState} from './primitive-account.js';

/** Hilton's GraphQL reads for the browser-primitives path: the request the extension's capture used
 * to build (`prepareFetch`, registry/hilton.ts endpoints and request metadata), now built here and sent
 * through the policy's `hilton.graphql` request rule; and the response checks and public-value
 * guards (`pricingValue`) applied to the returned body.
 *
 * Bound in the page by the policy, never seen here: the member's guest id (`variables.guestId`,
 * the `webGuestMetadata` cookie's `guestId`, write-only). Without it the page sends nothing
 * (`binding-absent`); that is signed out only when the page itself independently settles signed
 * out, otherwise a session or configuration fault (SITE_CHANGED, as the installed capture's
 * refusal was). The policy's `require` checks keep the installed capture's eligibility (a user
 * token, not corporate) in the page; a refused cookie sends nothing (`binding-refused`) and reads
 * SITE_CHANGED `hilton-<kind>-account-changed`. The guest id's digit shape is not expressible on a
 * bound path; `maxLength` bounds it. The cache id is this command's own random id: the legacy
 * recipe's `ephemeral` origin. */
export const hiltonGraphRule = 'hilton.graphql';
export const hiltonGraphURL = 'https://www.hilton.com/graphql/customer';
type Kind = 'rooms' | 'payment';
type Tree = Record<string, any>;
/** The operation names the native page sends as `originalOpName`. */
const originalOperationNames: Record<Kind, string> = {rooms: 'getRoomRates', payment: 'getShopPaymentOptions'};
/** The read documents of this path. The rooms read also selects the room's `roomRates` (a field of
 * the room type in Hilton's registered availability read): every rate the room lists, packages
 * included, which `roomOnlyRates` leaves out (real-par2 2026-12-22). This path has no installed
 * field authority; the legacy connector path keeps the registered document. */
export const hiltonGraphDocuments: Record<Kind, string> = {
    rooms: hiltonReadDocuments['hilton.rooms'].replace(' serviceChargeDesc: serviceChargeDetails }\n',
        ' serviceChargeDesc: serviceChargeDetails }\n    roomRates { roomTypeCode ratePlanCode rateAmount guarantee { nonRefundable isAfterCxlDeadline } ratePlan { confidentialRates ratePlanName ratePlanDesc ratePlanCode } serviceChargeDesc: serviceChargeDetails }\n'),
    payment: hiltonReadDocuments['hilton.payment'],
};
const operationName = (kind: Kind) => /^query\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(hiltonGraphDocuments[kind])![1]!;
const headers = {'accept': 'application/json; charset=utf-8', 'content-type': 'application/json; charset=utf-8', 'dx-platform': 'web'};
const maxBodyBytes = 262144;

/** The pricing configuration the rooms page publishes in `window.__ENV` (two own-data reads). */
export interface PricingConfig {endpoint: unknown; version: unknown}
export async function readPricingConfig(tab: HiltonTab): Promise<PricingConfig> {
    return {endpoint: await tab.value(['__ENV', 'DX_GRAPHQL_CLIENT_URI']), version: await tab.value(['__ENV', 'APP_VER'])};
}
/** The legacy `pricing` profile: the client endpoint is Hilton's customer GraphQL endpoint and the
 * version is absent or a bounded plain token. */
export function pricingProfile(config: PricingConfig): boolean {
    const endpoint = (() => { try { return typeof config.endpoint === 'string' && config.endpoint.length <= 512 && new URL(config.endpoint, 'https://www.hilton.com').href === hiltonGraphURL; } catch { return false; } })();
    return endpoint && (config.version === undefined || typeof config.version === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:+-]{0,95}$/.test(config.version));
}

/** The request as the native page sends it: URL query in the native order, fixed headers, body. */
export function graphRequest(kind: Kind, input: Tree, stay: HiltonStay, config: PricingConfig, cacheId: string): {url: string; headers: Record<string, string>; body: string} {
    const version = typeof config.version === 'string' ? config.version : 'dx-res-ui:0.0.1';
    if (version.length > 128 || /[\x00-\x1f\x7f]/.test(version)) throw new HotelError('SITE_CHANGED', `hilton-${kind}-configuration`);
    const url = new URL(hiltonGraphURL);
    for (const [key, value] of [['appName', 'dx-res-ui'], ['appVersion', version], ['operationName', operationName(kind)], ['originalOpName', originalOperationNames[kind]], ['bl', 'en'], ['ctyhocn', stay.code]]) url.searchParams.set(key!, value!);
    return {url: url.href, headers, body: JSON.stringify({query: hiltonGraphDocuments[kind], operationName: operationName(kind), variables: {...input, cacheId}})};
}

// ---------- public-value guards (registry/hilton.ts `pricingValue`) ----------
const prefix = (base: string, paths: string[]) => paths.map(path => `${base}.${path}`);
const pricingTextPaths: Record<string, readonly string[]> = {
    rooms: prefix('data.hotel.shopAvail.roomTypes.*', ['roomOnlyRates.*.ratePlan.ratePlanName', 'roomOnlyRates.*.hhonorsDiscountRate.ratePlan.ratePlanName', 'roomRates.*.ratePlan.ratePlanName', 'redemptionRoomRates.*.ratePlan.ratePlanName', 'redemptionRoomRates.*.ratePlan.redemptionType']),
    payment: [...prefix('data.hotel.shopPaymentOptions.bookGuarantee', ['cxlPolicyDesc', 'guarPolicyDesc']),
        ...prefix('data.hotel.shopPaymentOptions.totals.roomRates.*', ['guarantee.cxlPolicyDesc', 'guarantee.guarPolicyDesc', 'roomType.roomTypeName', 'ratePlan.ratePlanName',
            'ratePlan.redemptionType', 'pamEligibleRoomRate.ratePlan.redemptionType', 'ratePlan.serviceChargePeriods.*.charges.*.description'])],
};
/** Native pricing fixtures include malformed flags and currency strings; a value outside these
 * shapes refuses the read, as the installed registry refuses the capture. */
export function pricingValue(kind: Kind, path: readonly (string | number)[], value: unknown): boolean {
    const field = path[path.length - 1];
    if (field === 'ratePlanCode' || field === 'roomTypeCode') return value === null || typeof value === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(value) && !/[0-9]{8,}/.test(value);
    if (pricingTextPaths[kind]!.includes(path.map(v => typeof v === 'number' ? '*' : v).join('.'))) return value === null || typeof value === 'string' && !/\b[0-9]{8,}\b/.test(value);
    if (field === 'nonRefundable' || field === 'isAfterCxlDeadline' || field === 'confidentialRates') return value === null || typeof value === 'boolean';
    if (field === 'currencyCode') return value === null || typeof value === 'string' && /^[A-Z]{3}$/.test(value);
    return true;
}
/** Every leaf passes `pricingValue`; rate-category tokens (private in the registry) are dropped. */
export function publicPricing(kind: Kind, tree: unknown, path: (string | number)[] = []): unknown {
    if (Array.isArray(tree)) return tree.map((v, i) => publicPricing(kind, v, [...path, i]));
    if (tree && typeof tree === 'object') {
        const out: Tree = {};
        for (const [key, v] of Object.entries(tree)) if (key !== 'rateCategoryToken') out[key] = publicPricing(kind, v, [...path, key]);
        return out;
    }
    if (!pricingValue(kind, path, tree)) throw new HotelError('SITE_CHANGED', `hilton-${kind}-invalid-result`);
    return tree;
}

/** The response checks of the legacy `read`: status, GraphQL errors, JSON root, Hilton's
 * `dx-completeness: 0` (an incomplete answer), the property echo. */
export function interpretGraph(kind: Kind, record: Pick<NetworkRecord, 'status' | 'chunk' | 'complete' | 'truncated'> & {headers?: Record<string, string | null>}, stay: HiltonStay): Tree {
    const fail = (code: 'ACCESS_DENIED' | 'SIGNED_OUT' | 'SITE_CHANGED' | 'NETWORK_ERROR', step: string): never => { throw new HotelError(code, step); };
    let body: unknown;
    try { body = record.chunk === null ? undefined : JSON.parse(record.chunk); } catch { body = undefined; }
    const errors = (body as Tree | undefined)?.errors;
    const errorStatus = Array.isArray(errors) ? errors.map(e => Number(e?.extensions?.code)).find(code => [401, 403, 429].includes(code)) : undefined;
    if (record.status === 401 || errorStatus === 401) fail('SIGNED_OUT', `hilton-${kind}-session`);
    if ([403, 429].includes(record.status) || errorStatus === 403 || errorStatus === 429) fail('ACCESS_DENIED', `hilton-${kind}-http`);
    if (record.status !== 200) fail('NETWORK_ERROR', `hilton-${kind}-http`);
    if (!record.complete || record.truncated || record.headers?.['dx-completeness'] === '0' || !body || typeof body !== 'object' || Array.isArray(body) || Array.isArray(errors) && errors.length > 0 || errors !== undefined && !Array.isArray(errors)) fail('SITE_CHANGED', `hilton-${kind}-response`);
    const hotel = (publicPricing(kind, body) as Tree).data?.hotel;
    if (!hotel || typeof hotel !== 'object' || hotel.ctyhocn !== stay.code) fail('SITE_CHANGED', `hilton-${kind}-property-echo`);
    return hotel;
}

/** A signed-out read's prices of one kind that Hilton does not show this visitor: the request needs
 * a signed-in guest id and was not sent (`not-sent`), or the site answered 401 (`refused`). The rooms
 * read lists the room without them and says so; never a failure of the command. */
export class SignedOutPrices extends Error {
    constructor(readonly kind: Kind, readonly why: 'not-sent' | 'refused') { super('prices not shown signed out'); }
}
/** One command's pricing reads on one rooms document: one cache id for all of them. */
export class HiltonGraph {
    private readonly cacheId = randomUUID();
    constructor(private readonly tab: HiltonTab, private readonly stay: HiltonStay, private readonly config: PricingConfig) {}
    /** One read; returns `data.hotel`. A refused request reads the page's own refusal first. */
    async read(kind: Kind, input: Tree): Promise<Tree> {
        const request = graphRequest(kind, input, this.stay, this.config, this.cacheId);
        let record: NetworkRecord & {headers?: Record<string, string | null>};
        try { record = await this.tab.call('request.send', {document: this.tab.document!, rule: hiltonGraphRule, url: request.url, method: 'POST', headers: request.headers, body: request.body, maxBodyBytes}); }
        catch (error) {
            const code = primitiveCode(error);
            if (code === 'cancelled' || code === 'timeout' || code === 'epoch-lost') throw primitiveFailure(error, `hilton-${kind}`);
            // Signed out (the signed-out fallback): the policy binds a signed-in guest id, so a visitor's
            // page sends nothing. Its prices are then not shown to this visitor, not a lost session.
            if (this.tab.visitor && (code === 'binding-absent' || code === 'binding-refused')) throw new SignedOutPrices(kind, 'not-sent');
            if (code === 'binding-absent') {
                const page = await settledState(this.tab);
                if (page === 'signed-out') throw new HotelError('SIGNED_OUT', `hilton-${kind}-guest-absent`);
                if (page === 'access-denied') throw new HotelError('ACCESS_DENIED', 'hilton-rates-refusal');
                if (page === 'challenge') throw new HotelError('VERIFICATION_REQUIRED');
                throw new HotelError('SITE_CHANGED', `hilton-${kind}-guest-absent`);
            }
            let page: string | undefined;
            try { page = classifyPage(await samplePage(this.tab)); } catch { /* the original failure stands */ }
            if (page === 'access-denied') throw new HotelError('ACCESS_DENIED', 'hilton-rates-refusal');
            if (page === 'challenge') throw new HotelError('VERIFICATION_REQUIRED');
            // The guest cookie is not a member's ordinary session (legacy capture: user token, not corporate).
            if (code === 'binding-refused') throw new HotelError('SITE_CHANGED', `hilton-${kind}-account-changed`);
            throw primitiveFailure(error, `hilton-${kind}`);
        }
        try { return interpretGraph(kind, record, this.stay); }
        catch (error) {
            // A 401 to a signed-out read: the site does not show these prices to a visitor.
            if (this.tab.visitor && error instanceof HotelError && error.code === 'SIGNED_OUT' && error.step === `hilton-${kind}-session`) throw new SignedOutPrices(kind, 'refused');
            throw error;
        }
    }
}
