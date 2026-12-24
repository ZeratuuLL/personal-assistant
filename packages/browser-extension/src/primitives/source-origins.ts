/** Packaged permission data (g0-contract.md section 4): which origins belong to which source
 * lane. It is the extension's own declarative bound, beside the manifest's host_permissions:
 * a lane's delivered policy may only narrow it. `documents` are the pages a lane may bind,
 * read and act in (a subset of host_permissions); `requests` are the destinations its page
 * context may observe or send to. It holds no selector, path, query or page knowledge, and is
 * reviewed as permission data by the UX-0 audit. */
/*
 * `requestOnly` (R10) lists every `requests` origin that is not a document origin, with the uses
 * it is declared for: `send` (page-world `request.send`), `observe` (page-world recording), or
 * both. Such an origin serves no undeclared use, never confers document-binding authority, and the
 * extension context never sends to it: every request and observation runs in the page's own world.
 */
export const sourceOrigins = {
    alaska: {documents: ['https://www.alaskaair.com', 'https://auth0.alaskaair.com'], requests: ['https://www.alaskaair.com', 'https://auth0.alaskaair.com'], requestOnly: {}},
    delta: {documents: ['https://www.delta.com', 'https://signin.delta.com'], requests: ['https://www.delta.com', 'https://signin.delta.com', 'https://offer-api-prd.delta.com'],
        requestOnly: {'https://offer-api-prd.delta.com': ['observe']}},
    united: {documents: ['https://www.united.com'], requests: ['https://www.united.com'], requestOnly: {}},
    hilton: {documents: ['https://www.hilton.com'], requests: ['https://www.hilton.com'], requestOnly: {}},
    ihg: {documents: ['https://www.ihg.com'], requests: ['https://www.ihg.com', 'https://apis.ihg.com'], requestOnly: {'https://apis.ihg.com': ['send', 'observe']}},
    marriott: {documents: ['https://www.marriott.com'], requests: ['https://www.marriott.com'], requestOnly: {}},
} as const satisfies Record<string, {documents: readonly string[]; requests: readonly string[]; requestOnly: Readonly<Record<string, readonly RequestUse[]>>}>;
/** One declared use of a request-only origin (R10). */
export type RequestUse = 'send' | 'observe';
export type SourceId = keyof typeof sourceOrigins;
export const sourceIds = Object.keys(sourceOrigins) as SourceId[];
/** The hotel-connector lanes: the sources the hotel connector protocol serves. Permission data. */
export const hotelConnectorSources = ['hilton', 'ihg', 'marriott'] as const satisfies readonly SourceId[];
/** The flight-operation lanes: their `documents` (never `requests`) bound a flight tab scope. Permission data. */
export const flightTabSources = ['alaska', 'delta', 'united'] as const satisfies readonly SourceId[];
export function validSourceId(value: unknown): value is SourceId {
    return typeof value === 'string' && Object.hasOwn(sourceOrigins, value);
}
