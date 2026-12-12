// Pure Expedia flight mapping: harness query/filters -> documented request, and
// documented response -> existing flight result shape. No access, auth or I/O.
import type {
  CabinClass,
  FlightFilters,
  FlightLeg,
  FlightResult,
  SearchFlightsRequest,
  SearchFlightsResponse,
} from '../../../expedia/src/types.js';
import { FlightError } from '../errors.js';
import type { Filters } from '../filters.js';
import type { Fare, FlightOption, FlightSearch, FlightSegment, SearchResult } from '../types.js';

/** The query before Expedia is a registered source; a full FlightSearch is assignable. */
export type ExpediaQuery = Omit<FlightSearch, 'provider'>;
/** The mapped result without `query`; the caller attaches its FlightSearch. */
export type ExpediaMapped = Omit<SearchResult, 'query'>;
/** Why a search cannot be represented faithfully by the Expedia flight service. */
export type ExpediaUnsupported = 'points' | 'children' | 'selected-outbound' | 'cabin' | 'operating-airline';

/** Expedia's documented maximum result count; every search requests it. */
export const EXPEDIA_FLIGHT_LIMIT = 25;
export const expediaNonexhaustiveNote = "Other fares (including Basic Economy variants or different airlines) may exist on Expedia.com that aren't surfaced here.";

/**
 * Returns the first reason this search cannot be sent, or undefined. Call it
 * before any credential or provider access. Expedia states one airline per
 * offer and no operating carrier per segment, so the existing
 * operating-airline restriction is rejected rather than guessed or dropped.
 */
export function unsupported(query: ExpediaQuery, filters: Filters = {}): ExpediaUnsupported | undefined {
  if (query.points || filters.maxPoints !== undefined) return 'points';
  if (query.children > 0) return 'children';
  if (query.outboundFlight !== undefined || query.outboundFare !== undefined) return 'selected-outbound';
  if (filters.product && (filters.product.op !== '=' || filters.product.value === 'Saver')) return 'cabin';
  if (filters.airlines !== undefined) return 'operating-airline';
  return undefined;
}

/**
 * Builds the documented request. Only provider-supported meanings are sent;
 * every other filter stays a local `applyFilters` restriction on the result.
 * Throws UNSUPPORTED_SEARCH when `unsupported` would have rejected the search.
 */
export function toRequest(query: ExpediaQuery, filters: Filters = {}): SearchFlightsRequest {
  if (unsupported(query, filters)) throw new FlightError('UNSUPPORTED_SEARCH');
  const providerFilters: FlightFilters = {};
  const stops = filters.stops;
  const maxStops = stops?.op === '<' ? stops.value - 1 : stops?.op === '<=' || stops?.op === '=' ? stops.value : undefined;
  if (maxStops !== undefined && maxStops >= 0 && maxStops <= 5) providerFilters.max_stops = maxStops;
  let cabin: CabinClass | undefined;
  if (filters.product?.value === 'Main') { cabin = 'ECONOMY'; providerFilters.exclude_basic_economy = true; }
  else if (filters.product?.value === 'First') cabin = 'FIRST';
  const sort = filters.sort === 'price' ? 'PRICE' : filters.sort === 'duration' ? 'DURATION' : undefined;
  return {
    origin: query.origin,
    destination: query.destination,
    departure_date: query.depart,
    ...(query.returnDate ? { return_date: query.returnDate } : {}),
    adults: query.adults,
    limit: EXPEDIA_FLIGHT_LIMIT,
    ...(cabin ? { cabin_class: cabin } : {}),
    ...(Object.keys(providerFilters).length ? { filters: providerFilters } : {}),
    ...(sort ? { sort } : {}),
    ...(filters.currency ? { currency: filters.currency } : {}),
  };
}

/** Which response check rejected the mapping. A fixed label per check; never a provider value. */
export type ExpediaFlightMappingReason =
  | 'envelope' | 'synthetic' | 'results' | 'warnings' | 'party' | 'offer' | 'trip-shape'
  | 'leg' | 'leg-segments' | 'leg-duration' | 'leg-stops' | 'segment' | 'airport'
  | 'time-text' | 'time-format' | 'time-date' | 'carrier' | 'flight-number'
  | 'connection' | 'layover' | 'cabin' | 'price';
/**
 * The UNEXPECTED_RESPONSE raised by `toResult`, with the same public code, message
 * and exit code. `reason` is for private diagnostics only.
 */
export class ExpediaFlightMappingError extends FlightError {
  constructor(readonly reason: ExpediaFlightMappingReason) { super('UNEXPECTED_RESPONSE'); }
}

const fail = (reason: ExpediaFlightMappingReason): never => { throw new ExpediaFlightMappingError(reason); };
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const absent = (value: unknown): boolean => value === undefined || value === null;
const text =(value: unknown, reason: ExpediaFlightMappingReason): string => typeof value === 'string' && value.trim() ? value.trim() : fail(reason);
const airport = (value: unknown): string => typeof value === 'string' && /^[A-Z]{3}$/.test(value) ? value : fail('airport');
const positive = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
const currencyCode = (value: unknown): string | undefined => typeof value === 'string' && /^[A-Z]{3}$/.test(value) ? value : undefined;

interface LocalTime { stamp: string; offset?: string }
// Provider times are airport-local ISO with an optional numeric offset. Segment
// fields keep the provider's text unchanged; this parsed form exists only to
// validate it and to measure layovers.
function localTime(value: string): LocalTime {
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::00(?:\.0+)?)?([+-]\d{2}:\d{2})?$/.exec(value);
  if (!m) return fail('time-format');
  const stamp = `${m[1]}:00`;
  if (!Number.isFinite(Date.parse(`${stamp}Z`)) || new Date(`${stamp}Z`).toISOString().slice(0, 19) !== stamp) fail('time-date');
  return m[2] ? { stamp, offset: m[2] } : { stamp };
}
function minutesBetween(from: LocalTime, to: LocalTime): number {
  const instant = (t: LocalTime) => Date.parse(`${t.stamp}${from.offset && to.offset ? t.offset : 'Z'}`);
  return (instant(to) - instant(from)) / 60000;
}

interface MappedLeg { segments: FlightSegment[]; durationMinutes: number; layoverMinutes: number[] }
// The service sends no carrier on a segment. Its marketing designator is then the
// one that segment's own flight number leads with, as providers/airport-local.ts
// reads it: a two-character or three-letter designator followed, after any spaces
// or hyphens, by the flight digits. The number itself is kept unchanged. Nothing is
// taken from the offer's airline, and no name or operating carrier is inferred. A
// number without a recognizable designator leaves the segment with no stated carrier.
const LEADING_DESIGNATOR = /^([A-Z][A-Z0-9]|[0-9][A-Z]|[A-Z]{3})[\s-]*\d/;
const numberDesignator = (flightNumber: string): string => LEADING_DESIGNATOR.exec(flightNumber)?.[1] ?? fail('carrier');

function mapLeg(leg: FlightLeg | undefined): MappedLeg {
  if (!isRecord(leg)) return fail('leg');
  if (!Array.isArray(leg.segments) || !leg.segments.length) return fail('leg-segments');
  if (!Number.isSafeInteger(leg.duration_minutes) || leg.duration_minutes < 0) fail('leg-duration');
  if (leg.stops !== leg.segments.length - 1) fail('leg-stops');
  const segments: FlightSegment[] = [], layoverMinutes: number[] = [];
  let previous: { destination: string; arrival: LocalTime } | undefined;
  for (const s of leg.segments) {
    if (!isRecord(s)) fail('segment');
    const origin = airport(s.departure_airport), destination = airport(s.arrival_airport);
    const departure = text(s.departure_time, 'time-text'), arrival = text(s.arrival_time, 'time-text');
    const departs = localTime(departure), arrives = localTime(arrival);
    if (previous) {
      // A layover is only meaningful, and its clocks only comparable, at one airport.
      if (previous.destination !== origin) fail('connection');
      const layover = minutesBetween(previous.arrival, departs);
      if (!Number.isSafeInteger(layover) || layover < 0) fail('layover');
      layoverMinutes.push(layover);
    }
    previous = { destination, arrival: arrives };
    // A carrier the segment supplies is kept as sent, as before.
    const supplied = absent(s.carrier) ? undefined : text(s.carrier, 'carrier');
    const flightNumber = text(s.flight_number, 'flight-number');
    segments.push({ marketingAirline: supplied ?? numberDesignator(flightNumber), flightNumber, origin, destination, departure, arrival });
  }
  return { segments, durationMinutes: leg.duration_minutes, layoverMinutes };
}

function money(amount: number, currency: string | undefined): string {
  return currency ? new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(amount) : `${amount.toFixed(2)} (currency unverified)`;
}

function mapFare(result: FlightResult, request: SearchFlightsRequest, responseCurrency: unknown): Fare {
  const product = text(result.cabin_class, 'cabin');
  const cabin = product.toUpperCase().replace(/[\s-]+/g, '_');
  const basicExcluded = request.filters?.exclude_basic_economy === true;
  const tier = cabin === 'FIRST' ? 'First' : cabin === 'PREMIUM_ECONOMY' || (cabin === 'ECONOMY' && basicExcluded) ? 'Main' : undefined;
  if (result.price !== undefined && result.price !== null && !isRecord(result.price)) fail('price');
  const price = result.price ?? undefined;
  const cash = positive(price?.amount_per_person), total = positive(price?.amount_total);
  const currency = currencyCode(price?.currency) ?? currencyCode(responseCurrency);
  const indicators: string[] = [];
  if (total !== undefined) indicators.push(`reported total for ${request.adults} adult(s): ${money(total, currency)}`);
  if (cash !== undefined || total !== undefined) {
    indicators.push(price?.taxes_included === true ? 'taxes included' : price?.taxes_included === false ? 'taxes not included' : 'tax inclusion not reported');
  }
  indicators.push(result.baggage_included === true ? 'checked bag included' : result.baggage_included === false ? 'bags not included; extra fees may apply' : 'baggage inclusion not reported');
  const link = safeLink(result.deeplink_url);
  return {
    product,
    priceKind: 'itinerary',
    ...(tier ? { tier } : {}),
    priceBasis: cash !== undefined ? 'per-person' : 'unknown',
    priceScope: request.return_date ? 'round-trip' : 'one-way',
    available: true,
    ...(cash !== undefined ? { cash, ...(currency ? { currency } : {}) } : {}),
    indicators,
    ...(link ? { link } : {}),
  };
}

const runs = (segments: FlightSegment[], from: string, to: string): boolean => segments[0]?.origin === from && segments.at(-1)?.destination === to;

// Only an absolute https URL without embedded credentials is passed through, unchanged.
function safeLink(value: unknown): string | undefined {
  if (typeof value !== 'string' || /[\s\x00-\x1f\x7f]/.test(value)) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname && !url.username && !url.password ? value : undefined;
  } catch { return undefined; }
}

/**
 * Maps one Expedia response to complete itineraries: one option and one fare per
 * offer, with return legs on `returnSegments`. `request` must be the exact
 * object sent. Flight numbers are the provider's text unchanged; a segment
 * without its own carrier takes the designator its own flight number leads
 * with, and is rejected when the number has none. A valid offer whose outbound
 * does not run from the requested origin to the requested destination, or whose
 * return does not run back, is omitted. Synthetic data, malformed offers or a trip shape that contradicts
 * the request throw UNEXPECTED_RESPONSE as an ExpediaFlightMappingError naming
 * the failed check; an empty result throws NO_RESULTS.
 */
export function toResult(response: SearchFlightsResponse, request: SearchFlightsRequest, searchedAt = new Date().toISOString()): ExpediaMapped {
  if (!isRecord(response)) return fail('envelope');
  if (response.synthetic === true) return fail('synthetic');
  if (!Array.isArray(response.results)) return fail('results');
  if (response.warnings !== undefined && (!Array.isArray(response.warnings) || response.warnings.some(w => typeof w !== 'string'))) fail('warnings');
  if (isRecord(response.party) && (response.party.adults !== request.adults || response.party.children || response.party.infants_lap || response.party.infants_seat)) fail('party');
  if (!response.results.length) throw new FlightError('NO_RESULTS');
  const offers = response.results.map((result): FlightOption => {
    if (!isRecord(result)) return fail('offer');
    if (request.return_date ? !isRecord(result.return) : (result.return ?? undefined) !== undefined) return fail('trip-shape');
    const out = mapLeg(result.outbound);
    const back = request.return_date ? mapLeg(result.return) : undefined;
    return {
      timeBasis: 'airport-local',
      segments: out.segments,
      layoverMinutes: out.layoverMinutes,
      duration: `${Math.floor(out.durationMinutes / 60)}h ${out.durationMinutes % 60}m`,
      durationMinutes: out.durationMinutes,
      ...(back ? { returnSegments: back.segments, returnDurationMinutes: back.durationMinutes, returnLayoverMinutes: back.layoverMinutes } : {}),
      stops: out.segments.length - 1,
      fares: [mapFare(result, request, response.currency)],
    };
  });
  // The service can answer with a nearby airport. Only itineraries that start and end
  // at the requested airports are kept, here and so before any display limit; the rest
  // are omitted like any other local non-match, never relabelled and never replaced.
  const outbound = offers.filter(o => runs(o.segments, request.origin, request.destination)
    && (!o.returnSegments || runs(o.returnSegments, request.destination, request.origin)));
  const warnings = [
    ...(response.warnings ?? []),
    ...(response.cached === true ? [`Expedia returned a cached result${typeof response.cached_at === 'string' ? ` from ${response.cached_at}` : ''}.`] : []),
    expediaNonexhaustiveNote,
  ];
  return { outbound, searchedAt, warnings, coverage: 'complete' };
}
