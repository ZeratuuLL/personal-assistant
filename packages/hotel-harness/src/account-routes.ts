import type {HotelSource} from './sources.js';

// These are the fixed, human-visible account entry points. Keep them separate
// from search URLs: providers often route generic sign-in links to email-first
// or marketing flows that do not expose the credential fields we support.
export const hotelAccountLoginURLs:Readonly<Record<HotelSource,string>>={
  ihg:'https://www.ihg.com/rewardsclub/us/en/sign-in',
  hilton:'https://www.hilton.com/en/hilton-honors/login/',
  marriott:'https://www.marriott.com/sign-in.mi',
  hyatt:'https://www.hyatt.com/en-US/member/sign-in/traditional?returnUrl=https%3A%2F%2Fwww.hyatt.com',
};

export function hotelAccountLoginURL(source:HotelSource):string{return hotelAccountLoginURLs[source];}
