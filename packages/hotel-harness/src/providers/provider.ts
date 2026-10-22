import type { LayerReader } from '../layers/reader.js';
export interface HotelProvider {
    /** The `search`/`open`/`rooms`/`points` reads this provider implements (`layers/reader.ts`); each signs in by itself. */
    layers: LayerReader;
}
