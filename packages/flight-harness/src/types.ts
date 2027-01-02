import type {CaptureScope} from './capture-scope.js';
import {pricingNote, type PricingSession} from './pricing.js';
export type { SourceName as ProviderName } from "./sources.js";
import type { SourceName as ProviderName } from "./sources.js";
export interface FlightSearch {
  provider: ProviderName;
  profile: string;
  origin: string;
  destination: string;
  depart: string;
  returnDate?: string;
  adults: number;
  children: number;
  points: boolean;
  outboundFlight?: string;
  outboundFare?: string;
}
export interface FlightSegment {
  marketingAirline: string;
  operatingAirline?: string;
  operatingCarrier?: string;
  flightNumber: string;
  origin: string;
  destination: string;
  departure: string;
  arrival: string;
}
export interface Fare {
  product: string;
  priceKind?: "starting-from" | "itinerary";
  tier?: "Saver" | "Main" | "First";
  tiers?: ("Saver" | "Main" | "First")[];
  /** The airline's standard main product: Alaska Main, Delta Main Classic or United Economy Standard. */
  standard?: true;
  priceBasis?: "per-person" | "average-per-person" | "unknown";
  priceScope?: "one-way" | "round-trip" | "unknown";
  available: boolean;
  cash?: number;
  currency?: string;
  points?: number;
  indicators?: string[];
  /** Source-supplied https booking page for this exact fare, passed through unchanged. */
  link?: string;
}
export interface FaresNotRead {
  /** The cabin, or on a return the exact product, as the source names it. */
  cabin: string;
  /** The fares that may be there, each with all its tiers: alternatives, unlike the tiers of one mixed fare. */
  tiers: ("Saver" | "Main" | "First")[][];
  /** Other fares of the same cell were read. */
  partial?: true;
}
export interface FlightOption {
  timeBasis?: "airport-local";
  layoverMinutes?: number[];
  returnLayoverMinutes?: number[];
  segments: FlightSegment[];
  duration: string;
  durationMinutes?: number;
  returnSegments?: FlightSegment[];
  /** The source's flight details could not be read for this leg: its segments hold only what the
   * result row showed (flight numbers, the leg's ends), with '' for connections, and no operating airline. */
  detailsNotRead?: true;
  returnDetailsNotRead?: true;
  /** Cells of this option's leg whose fares the source did not let us read: never sold out or not offered. */
  faresNotRead?: FaresNotRead[];
  returnDurationMinutes?: number;
  stops: number;
  fares: Fare[];
}
export interface SearchResult {
  accessRoute?: 'chrome';
  captureFilters?: CaptureScope;
  query: FlightSearch;
  outbound: FlightOption[];
  inbound?: FlightOption[];
  searchedAt: string;
  warnings: string[];
  coverage?: "complete" | "initial-results" | "return-results";
  cache?: { source: "live" | "cache"; expiresAt: string };
  displayLimit?: number;
  /** Whose prices these are (pricing.ts); set on every search and return result, never cached. */
  pricing_session?: PricingSession;
  /** The plain sentence for `pricing_session`; absent for a verified profile. */
  pricing_note?: string;
  /** Internal, never rendered: a signed-out read whose one page sample showed an account signed in
   * (providers/visitor-sample.ts). `labelled` moves it into `pricing_session.site_shows_signed_in`. */
  siteShowsSignedIn?: true;
  /** Internal, never rendered or cached: a result whose prices were not read (providers/signed-out.ts). */
  pricesNotRead?: true;
  /** Internal: read live and not kept, as some fares were not read (cache.ts). Filters may hide those fares. */
  notSaved?: true;
}
/** The result with its label and sentence. */
export function labelled(result: SearchResult, session: PricingSession): SearchResult {
  const {pricing_note: _old, siteShowsSignedIn, pricesNotRead: _notRead, ...rest} = result;
  if (siteShowsSignedIn && session.state === 'signed_out') session = {...session, site_shows_signed_in: true};
  const note = pricingNote(session);
  return {...rest, pricing_session: session, ...(note ? {pricing_note: note} : {})};
}
