import { FlightError } from '../errors.js';
import type { Fare, FlightOption, FlightSearch, FlightSegment, SearchResult } from '../types.js';

/** Internal only: no public adapter until account, transport and price units are verified. */
export interface UnitedInitialResult extends SearchResult {
  unresolvedPrices: { option: number; fare: number; amount: number; currency: string }[];
}
type ObjectValue = Record<string, unknown>;
function fail(): never { throw new FlightError('UNEXPECTED_RESPONSE'); }
function invalid(): never { throw new FlightError('INVALID_INPUT'); }
const object = (value: unknown): ObjectValue =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : fail();
function list(value: unknown, max: number, min = 0): unknown[] {
  return Array.isArray(value) && value.length >= min && value.length <= max ? value : fail();
}
function text(value: unknown, pattern = /^[^\x00-\x1f\x7f-\x9f]{1,160}$/): string {
  return typeof value === 'string' && pattern.test(value) ? value : fail();
}
function numeric(value: unknown, max = 10_000_000): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max ? value : fail();
}
function minutes(value: unknown): number {
  const number = numeric(value, 10080);
  return Number.isInteger(number) && number > 0 ? number : fail();
}
const airport = (value: unknown) => text(value, /^[A-Z]{3}$/);
const airline = (value: unknown) => text(value, /^[A-Z0-9]{2}$/);
function date(value: unknown): string {
  const result = text(value, /^\d{4}-\d{2}-\d{2}$/);
  const time = Date.parse(result + 'T00:00:00Z');
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== result) fail();
  return result;
}
function timestamp(value: unknown, offset: unknown): string {
  const local = text(value, /^\d{4}-\d{2}-\d{2} ([01]\d|2[0-3]):[0-5]\d$/);
  date(local.slice(0, 10));
  if (typeof offset !== 'number' || !Number.isFinite(offset) || offset < -12 || offset > 14 || !Number.isInteger(offset * 60)) fail();
  const total = Math.abs(offset * 60);
  const zone = `${offset < 0 ? '-' : '+'}${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  return local.replace(' ', 'T') + ':00' + zone;
}

// JSON.parse is finite; an iterative budget rejects deeply nested/large trees
// before any recursive product traversal. Unknown fields are never projected.
function decode(raw: string): unknown[] {
  if (Buffer.byteLength(raw, 'utf8') > 8 * 1024 * 1024) fail();
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return fail(); }
  const events = list(parsed, 2048, 4);
  const queue: [unknown, number][] = [[parsed, 0]];
  let nodes = 0;
  while (queue.length) {
    const [value, depth] = queue.pop()!;
    if (++nodes > 200000 || depth > 32) fail();
    if (value !== null && typeof value === 'object') {
      const children = Array.isArray(value) ? value : Object.values(value);
      if (nodes + queue.length + children.length > 200000) fail();
      for (const child of children) queue.push([child, depth + 1]);
    }
  }
  return events;
}
function requireQuery(query: FlightSearch, capturedAt: string): void {
  if (query.provider !== 'united' || query.adults !== 1 || query.children !== 0 || query.points !== false ||
      !query.returnDate || query.outboundFlight !== undefined || query.outboundFare !== undefined) invalid();
  try {
    if (airport(query.origin) === airport(query.destination) || date(query.depart) >= date(query.returnDate)) invalid();
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(capturedAt) ||
        !Number.isFinite(Date.parse(capturedAt)) || new Date(capturedAt).toISOString() !== capturedAt.replace(/Z$/, capturedAt.includes('.') ? 'Z' : '.000Z')) invalid();
  } catch { invalid(); }
}
function requireMeta(event: ObjectValue, query: FlightSearch): void {
  if (event.status !== 'success' || event.tripNumber !== 1 || event.origin !== query.origin ||
      event.destination !== query.destination || event.departDate !== query.depart) fail();
  const legs = list(event.tripSummary, 2, 2).map(object);
  if (legs[0]!.origin !== query.origin || legs[0]!.destination !== query.destination || legs[0]!.departDate !== query.depart ||
      legs[1]!.origin !== query.destination || legs[1]!.destination !== query.origin || legs[1]!.departDate !== query.returnDate) fail();
}
function families(event: ObjectValue): Map<string, string> {
  const result = new Map<string, string>();
  for (const item of list(event.farefamilies, 64, 1)) {
    const family = object(item), name = text(family.name, /^[A-Z0-9-]{1,80}$/);
    if (result.has(name)) fail();
    const label = text(family.productType).trim();
    const description = family.description === undefined ? '' : text(family.description).trim();
    result.set(name, [label, description].filter(Boolean).join(' '));
  }
  return result;
}
function segment(raw: ObjectValue): FlightSegment {
  const carrier = airline(raw.marketingCarrier);
  const departure = timestamp(raw.departDateTime, raw.orgTimezoneOffset);
  const arrival = timestamp(raw.destinationDateTime, raw.destTimezoneOffset);
  if ((Date.parse(arrival) - Date.parse(departure)) / 60000 !== minutes(raw.travelMinutes)) fail();
  const origin = airport(raw.origin), destination = airport(raw.destination);
  if (origin === destination) fail();
  return {
    marketingAirline: carrier,
    flightNumber: `${carrier} ${text(raw.flightNumber, /^\d{1,4}$/)}`,
    origin, destination, departure, arrival,
    ...(raw.operatingCarrier === undefined ? {} : { operatingCarrier: airline(raw.operatingCarrier) }),
    ...(raw.operatingCarrierDescription === undefined ? {} : { operatingAirline: text(raw.operatingCarrierDescription) }),
  };
}
function normalize(raw: ObjectValue, query: FlightSearch, labels: Map<string, string>) {
  const connections = list(raw.connections, 4).map(object);
  for (const connection of connections) {
    // The observed connections are a flat array, each with no nested connections.
    if (list(connection.connections, 0).length) fail();
  }
  const segments = [raw, ...connections].map(segment);
  if (segments[0]!.origin !== query.origin || segments.at(-1)!.destination !== query.destination ||
      !segments[0]!.departure.startsWith(query.depart + 'T')) fail();
  for (let i = 1; i < segments.length; i++) {
    const previous = segments[i - 1]!, next = segments[i]!;
    if (previous.destination !== next.origin || Date.parse(next.departure) < Date.parse(previous.arrival)) fail();
  }
  const durationMinutes = minutes(raw.travelMinutesTotal);
  if ((Date.parse(segments.at(-1)!.arrival) - Date.parse(segments[0]!.departure)) / 60000 !== durationMinutes) fail();

  const fares: Fare[] = [], amounts: { fare: number; amount: number; currency: string }[] = [];
  let products = 0;
  const visit = (items: unknown, depth = 0) => {
    if (depth > 8) fail();
    for (const item of list(items, 64)) {
      if (++products > 64) fail();
      const product = object(item), family = text(product.fareFamily, /^[A-Z0-9-]{1,80}$/);
      const label = labels.get(family);
      if (!label) fail();
      const indicators = [label];
      // Preserve provider labels/booleans; never infer Alaska's cabin order.
      for (const [field, description] of [
        ['refundableIndicator', 'Refundable'], ['nonRefundableIndicator', 'Nonrefundable'],
        ['noChangeFeeIndicator', 'No change fee'], ['isElf', 'Basic economy'],
      ] as const) {
        if (product[field] !== undefined && typeof product[field] !== 'boolean') fail();
        if (product[field] === true) indicators.push(description);
      }
      if (product.refundableIndicator === true && product.nonRefundableIndicator === true) fail();
      const prices = list(product.prices, 8);
      if (!prices.length) fares.push({ product: family, available: false, priceBasis: 'unknown', priceScope: 'unknown', indicators });
      for (const item of prices) {
        const price = object(item);
        if (price.pricingType !== 'Fare') fail();
        const currency = text(price.currency, /^[A-Z]{3}$/), amount = numeric(price.amount);
        amounts.push({ fare: fares.length, amount, currency });
        fares.push({ product: family, available: true, currency, priceBasis: 'unknown', priceScope: 'unknown', indicators: [...indicators] });
      }
      visit(product.nestedProducts, depth + 1);
    }
  };
  visit(raw.products);
  if (!fares.length) fail();
  const option: FlightOption = { segments, durationMinutes, duration: `${Math.floor(durationMinutes / 60)}h ${durationMinutes % 60}m`, stops: segments.length - 1, fares };
  return { option, amounts };
}

/** Accepts parsed-event JSON, not SSE wire text. Capture time must be supplied. */
export function parseUnitedInitialResponse(raw: string, query: FlightSearch, capturedAt: string): UnitedInitialResult {
  requireQuery(query, capturedAt);
  const events = decode(raw), outbound: FlightOption[] = [], unresolvedPrices: UnitedInitialResult['unresolvedPrices'] = [];
  let meta = false, labels: Map<string, string> | undefined;
  const completed = new Set<string>();
  for (const [index, item] of events.entries()) {
    const event = object(item);
    if (event.type === 'meta') {
      if (index !== 0 || meta) fail();
      requireMeta(event, query); meta = true;
    } else if (event.type === 'farefamilies') {
      if (!meta || labels || outbound.length || completed.size) fail();
      labels = families(event);
    } else if (event.type === 'flightOption') {
      if (!meta || !labels) fail();
      const { option, amounts } = normalize(object(event.flight), query, labels);
      if (completed.has(option.stops === 0 ? 'nonstop' : 'stops')) fail();
      unresolvedPrices.push(...amounts.map(amount => ({ option: outbound.length, ...amount })));
      outbound.push(option);
    } else if (event.type === 'progress') {
      if (!meta || !labels || event.status !== 'Completed' || (event.category !== 'nonstop' && event.category !== 'stops') || completed.has(event.category)) fail();
      completed.add(event.category);
    } else fail();
  }
  if (!meta || !labels || completed.size !== 2) fail();
  return { query: { ...query }, searchedAt: capturedAt, outbound, unresolvedPrices, coverage: 'initial-results', warnings: [
    'Initial outbound candidates only; return choices and selected-itinerary quotes are unverified.',
    'Provider amounts have unverified passenger basis and quote scope; they are excluded from displayed and comparable prices.',
    'Offline response parsing does not establish a live quote. The timestamp is the supplied capture time.',
  ] };
}
