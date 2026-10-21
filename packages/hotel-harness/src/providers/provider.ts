import type { Sessions } from '../session.js';
import type { ConnectorSeams } from './connector-run.js';
import type { HotelCapabilities, HotelSource } from '../sources.js';
import type { HotelPriceEvidence, HotelQuery, HotelResult, SearchCriteria } from '../types.js';
import type { InvocationAuth } from '../connector/recovery.js';
import type { LayerReader } from '../layers/reader.js';
export interface AccountOptions {
    sessions?: Sessions;
    onHumanLogin?: (message: string) => void;
    signal?: AbortSignal;
    connector?: ConnectorSeams;
}
export interface SearchContext {
    signal?: AbortSignal;
    refresh?: boolean;
    onHumanLogin?: (message: string) => void;
    connector?: ConnectorSeams;
    invocation?: InvocationAuth;
}
export interface HotelProvider {
    source: HotelSource;
    label: string;
    capabilities: HotelCapabilities;
    assertQuerySupported(query: HotelQuery): void;
    search(query: HotelQuery, criteria: SearchCriteria, context: SearchContext): Promise<HotelResult>;
    validateEvidence(evidence: HotelPriceEvidence, query: HotelQuery): void;
    account: {
        connect(profile: string, action: 'check' | 'login', options: AccountOptions): Promise<string>;
    };
    /** The layered `search`/`open`/`rooms`/`points` reads this provider implements (`layers/reader.ts`). */
    layers?: Partial<LayerReader>;
}
export type HotelProviderAdapter = Omit<HotelProvider, 'source' | 'label' | 'capabilities'>;
