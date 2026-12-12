import type { HotelError } from '../errors.js';
import type { LayerReader } from '../layers/reader.js';
import type { LayerCommand, LayerQuery } from '../layers/request.js';
export interface HotelProvider {
    /** The `search`/`open`/`rooms`/`points` reads this provider implements (`layers/reader.ts`); each signs in by itself. */
    layers: LayerReader;
    /** The provider's own failure when it cannot serve the command as asked (a command or filter it does
     * not have); absent for a provider that serves every command. Asked first, before any saved result,
     * name or access. */
    refuses?(command: LayerCommand, queries: LayerQuery[]): HotelError | undefined;
}
