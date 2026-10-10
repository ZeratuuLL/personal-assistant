import {mapHotelProviderDefinitions,type HotelSource} from './provider-definitions.js';

// These are the fixed, human-visible account entry points. Keep them separate
// from search URLs: providers often route generic sign-in links to email-first
// or marketing flows that do not expose the credential fields we support.
export const hotelAccountLoginURLs:Readonly<Record<HotelSource,string>>=
  mapHotelProviderDefinitions(({accountLoginUrl})=>accountLoginUrl);

export function hotelAccountLoginURL(source:HotelSource):string{return hotelAccountLoginURLs[source];}
