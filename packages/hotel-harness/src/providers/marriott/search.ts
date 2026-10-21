import { HotelError } from '../../errors.js';
import { validateCriteria } from '../../request.js';
import { defaultMarriottMaxDistanceKm,marriottMaxDistanceKm } from '../../request.js';
import type { HotelQuery,HotelResult,SearchCriteria } from '../../types.js';
import type { LocalHotelOperation } from '../../connector/operation.js';
import { commandSignal,runConnector,type ConnectorSeams } from '../connector-run.js';
import type { HotelProviderAdapter } from '../provider.js';
import { marriottAccount,marriottMethods } from './account.js';
import { MarriottAccountDriver } from './connector-account.js';
import { labelMarriottAccountError } from './errors.js';
import { searchMarriottThroughConnector } from './connector-search.js';
import { validateMarriottEvidence } from './evidence.js';
import { assertMarriottPublicQuery } from './normalize.js';
import { marriottLayers } from './layers.js';

/** The engine owns the recovery policy for Marriott; this supplies its driver, credentials and invocation budget. */
export async function searchMarriott(query: HotelQuery, criteria: SearchCriteria & { signal?: AbortSignal; onHumanLogin?: (message: string) => void; connector?: ConnectorSeams; invocation?: import('../../connector/recovery.js').InvocationAuth } = {}): Promise<HotelResult> {
    assertMarriottPublicQuery(query);
    validateCriteria(criteria);
    if ((criteria.maxDistanceKm ?? defaultMarriottMaxDistanceKm) > marriottMaxDistanceKm) throw new HotelError('INVALID_SEARCH', 'max-distance');
    query = structuredClone(query);
    criteria = { ...criteria, budgets: criteria.budgets ? structuredClone(criteria.budgets) : undefined };
    const { signal: external, onHumanLogin, connector, invocation, ...search } = criteria;
    const { signal, dispose } = commandSignal(external);
    // One fresh driver per operation (search, then any authentication operation); an account
    // failure, including SESSION_UNKNOWN after a proof returns unavailable, is labelled from the
    // latest driver's trace. Search and pricing steps are kept as they are.
    let driver: MarriottAccountDriver | undefined;
    try {
        return await runConnector<HotelResult>({ source: 'marriott', profile: query.profile, action: 'search', methods: marriottMethods, driver: () => driver = new MarriottAccountDriver(connector?.marriottTiming), signal, onHumanLogin, seams: connector, invocation },
            // Operation rotation when the command offers it (connector-run.ts `reopen`).
            (operation, parts) => searchMarriottThroughConnector(operation, query, search, { driver: parts.driver as MarriottAccountDriver, credentials: parts.credentials, invocation: parts.invocation, timing: connector?.marriottTiming, reopen: (parts as { reopen?: () => Promise<LocalHotelOperation> }).reopen }), 'search');
    } catch (error) { throw driver ? labelMarriottAccountError(error, driver.trace) : error; }
    finally { dispose(); }
}

export const marriottProviderAdapter: HotelProviderAdapter = {
    assertQuerySupported: assertMarriottPublicQuery,
    search: (query, criteria, context) => searchMarriott(query, { ...criteria, signal: context.signal, onHumanLogin: context.onHumanLogin, connector: context.connector, invocation: context.invocation }),
    validateEvidence: validateMarriottEvidence,
    account: marriottAccount,
    layers: marriottLayers,
};
