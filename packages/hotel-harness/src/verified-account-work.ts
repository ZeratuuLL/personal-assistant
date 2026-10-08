import type {HotelAccountProvenance} from './types.js';
export interface VerifiedAccountValue<T>{value:T;provenance:HotelAccountProvenance}
// Work receives a copy: it cannot mutate the snapshots used for continuity.
export function immutableAccountSnapshot<T>(value:T):T{
 const copy=structuredClone(value);
 const freeze=(item:unknown):void=>{if(item&&typeof item==='object'){for(const child of Object.values(item))freeze(child);Object.freeze(item);}};
 freeze(copy);return copy;
}
