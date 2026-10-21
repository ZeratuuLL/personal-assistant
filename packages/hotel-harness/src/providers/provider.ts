import type { Sessions } from '../session.js';
import type { ConnectorSeams } from './connector-run.js';
import type { LayerReader } from '../layers/reader.js';
export interface AccountOptions {
    sessions?: Sessions;
    onHumanLogin?: (message: string) => void;
    signal?: AbortSignal;
    connector?: ConnectorSeams;
}
export interface HotelProvider {
    account: {
        connect(profile: string, action: 'check' | 'login', options: AccountOptions): Promise<string>;
    };
    /** The `search`/`open`/`rooms`/`points` reads this provider implements (`layers/reader.ts`). */
    layers: LayerReader;
}
