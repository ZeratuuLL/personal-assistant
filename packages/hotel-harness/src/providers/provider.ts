import type { HotelProgress } from '../../../browser-extension/src/hotel/protocol.js';
import type { Sessions } from '../session.js';
import type { ConnectorSeams } from './connector-run.js';
import type { HotelCapabilities, HotelSource } from '../sources.js';
import type { HotelPriceEvidence, HotelQuery, HotelResult, SearchCriteria } from '../types.js';
export interface ConnectionOptions {
    sessions?: Sessions;
    browserDirectory?: string;
    transportSource?: string;
    transportProfile?: string;
}
export interface AccountOptions {
    sessions?: Sessions;
    onProgress?: (event: HotelProgress) => void;
    onHumanLogin?: (message: string) => void;
    signal?: AbortSignal;
    connector?: ConnectorSeams;
}
export interface SearchContext {
    signal?: AbortSignal;
    refresh?: boolean;
    onHumanLogin?: (message: string) => void;
    connector?: ConnectorSeams;
}
export interface HotelProvider {
    source: HotelSource;
    label: string;
    capabilities: HotelCapabilities;
    assertQuerySupported(query: HotelQuery): void;
    search(query: HotelQuery, criteria: SearchCriteria, context: SearchContext): Promise<HotelResult>;
    validateEvidence(evidence: HotelPriceEvidence, query: HotelQuery): void;
    account: {
        setupConnection(profile: string, options: ConnectionOptions): Promise<string>;
        connect(profile: string, action: 'setup' | 'attach' | 'check' | 'manual', options: AccountOptions): Promise<string>;
    };
}
export type HotelProviderAdapter = Omit<HotelProvider, 'source' | 'label' | 'capabilities'>;
