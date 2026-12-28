// Private, value-free evidence for one Expedia search: the access stages it
// passed and whether what the harness shows agrees with what Expedia returned.
//
// The comparison runs in memory. Expected display facts are derived here,
// independently, from the raw response by the existing result contracts; the
// harness mappers are not imported, so their output is never compared with
// itself. Only closed stage names, the validated profile alias, the process id,
// times, verdicts and integer counts are written. Names, amounts, links,
// schedules, requests, contacts, tokens, tenants, codes, headers and bodies are
// never written, printed or kept after the call.
//
// The recorder never throws, prints or changes the operation. A record that
// could not be written is missing; a record whose comparison did not finish is
// marked unavailable. Neither is a pass.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { AccessStage } from "./access.js";
import type { FlightResult, FlightSegment as RawSegment, SearchFlightsResponse, SearchStaysResponse, StayResult } from "./types.js";

// --- Shown results (structural; the harness types are assignable) ---

/** A hotel search card as the hotel tool shows it. */
export interface ShownHotel {
  name: string;
  price: { amount: string; unit: string } | "no price shown" | "sold out" | "coming soon" | "not read";
  link?: string;
}

export interface ShownFlightSegment {
  marketingAirline: string;
  flightNumber: string;
  origin: string;
  destination: string;
  departure: string;
  arrival: string;
}

export interface ShownFare {
  cash?: number;
  currency?: string;
  link?: string;
}

/** One flight option after `applyFilters`; its fares may come from several Expedia offers. */
export interface ShownFlightOption {
  segments: ShownFlightSegment[];
  returnSegments?: ShownFlightSegment[];
  fares: ShownFare[];
}

// --- Recorder ---

export interface RecordStart {
  tool: "flight" | "hotel";
  operation: "search";
  profile: string;
}

export interface EvidenceRecord {
  /** One access stage, in order. Anything other than an `AccessStage` is counted, not kept. */
  stage(name: AccessStage): void;
  /** Compares the shown hotel cards with the stays response they came from. */
  stays(raw: SearchStaysResponse, shown: readonly ShownHotel[]): void;
  /** Compares the shown flight options (after filtering and merging) with the flights response. */
  flights(raw: SearchFlightsResponse, shown: readonly ShownFlightOption[]): void;
  /** Marks the record complete. Returns whether the complete record was saved. Later calls do nothing. */
  finish(): boolean;
}

export type Verdict = "match" | "mismatch" | "unavailable";

/** Counts of returned occurrences and shown items; `unmatchedByField` counts unmatched shown items separated from a returned occurrence by that fact alone. */
export interface Comparison {
  kind: "stays" | "flights";
  verdict: Verdict;
  returned?: number;
  shown?: number;
  matched?: number;
  unmatched?: number;
  unmatchedByField?: Record<string, number>;
}

// Exactly the coordinator's stages: the record type fails to compile if
// `AccessStage` gains or loses a value.
const STAGES: Record<AccessStage, true> = {
  "saved-access-absent": true,
  "saved-access-expired": true,
  "saved-access-verified": true,
  "verification-requested": true,
  "mail-code-found": true,
  "code-submitted": true,
  "new-access-verified": true,
  "access-saved": true,
  "content-dispatched": true,
  "content-returned": true,
};
const PROFILE_PATTERN = /^(?=.{1,32}$)[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/;
const MAX_STAGES = 64;
const MAX_COMPARISONS = 8;

/** The protected folder holding one private folder per recorded search. */
const expediaRunsDir = (): string =>
  path.join(os.homedir(), "Library", "Application Support", "Personal Assistant", "runs", "expedia");

function ownDirectory(directory: string): boolean {
  const info = fs.lstatSync(directory);
  return info.isDirectory() && !info.isSymbolicLink() && (process.getuid === undefined || info.uid === process.getuid());
}

function runDirectory(root: string | undefined): string | undefined {
  try {
    const base = root ?? expediaRunsDir();
    if (root === undefined) fs.mkdirSync(base, { recursive: true, mode: 0o700 });
    if (!ownDirectory(base)) return undefined;
    const directory = path.join(base, `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}-${randomBytes(4).toString("hex")}`);
    fs.mkdirSync(directory, { mode: 0o700 });
    return ownDirectory(directory) ? directory : undefined;
  } catch {
    return undefined;
  }
}

const inert: EvidenceRecord = { stage() {}, stays() {}, flights() {}, finish: () => false };

/**
 * Starts the private record of one search. `root` is a test-only replacement
 * for the protected runs folder; only a caller's code can pass it.
 */
export function startRecord(start: RecordStart, root?: string): EvidenceRecord {
  try {
    if (
      (start?.tool !== "flight" && start?.tool !== "hotel") ||
      start.operation !== "search" ||
      typeof start.profile !== "string" ||
      !PROFILE_PATTERN.test(start.profile)
    ) {
      return inert;
    }
    const directory = runDirectory(root);
    if (directory === undefined) return inert;
    const file = path.join(directory, "record.json");
    const state = {
      version: 1,
      tool: start.tool,
      operation: start.operation,
      profile: start.profile,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      finishedAt: undefined as string | undefined,
      status: "running" as "running" | "complete",
      stages: [] as { at: string; stage: AccessStage }[],
      invalidStages: 0,
      droppedStages: 0,
      comparisons: [] as (Comparison & { at: string })[],
      droppedComparisons: 0,
    };
    let done = false;
    const save = (): boolean => write(file, JSON.stringify(state, null, 2) + "\n");
    const compared = (comparison: Comparison) => {
      if (state.comparisons.length >= MAX_COMPARISONS) state.droppedComparisons += 1;
      else state.comparisons.push({ at: new Date().toISOString(), ...comparison });
      save();
    };
    if (!save()) return inert;
    return {
      stage(name) {
        if (done) return;
        try {
          if (typeof name !== "string" || !Object.hasOwn(STAGES, name)) state.invalidStages += 1;
          else if (state.stages.length >= MAX_STAGES) state.droppedStages += 1;
          else state.stages.push({ at: new Date().toISOString(), stage: name });
          save();
        } catch {
          // The record stays incomplete; the operation is unaffected.
        }
      },
      stays(raw, shown) {
        if (!done) compared(guarded("stays", () => compareStays(raw, shown)));
      },
      flights(raw, shown) {
        if (!done) compared(guarded("flights", () => compareFlights(raw, shown)));
      },
      finish() {
        if (done) return false;
        done = true;
        state.status = "complete";
        state.finishedAt = new Date().toISOString();
        return save();
      },
    };
  } catch {
    return inert;
  }
}

function guarded(kind: Comparison["kind"], run: () => Comparison): Comparison {
  try {
    return run();
  } catch {
    return { kind, verdict: "unavailable" };
  }
}

// Atomic private replacement, as the flight diagnostic writer does it.
function write(file: string, text: string): boolean {
  const next = `${file}.next`;
  try {
    const fd = fs.openSync(next, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW, 0o600);
    try {
      fs.writeSync(fd, text);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(next, file);
    return true;
  } catch {
    return false;
  }
}

// --- Matching ---

/** One item's canonical facts; undefined where the value cannot be a valid fact. */
type Facts<F extends string> = Record<F, string | undefined>;

/**
 * Matches each shown item against an unconsumed returned occurrence with the
 * same complete canonical facts. Equal facts make occurrences interchangeable,
 * so consuming from a count per fact set is an exact multiset match.
 *
 * `unmatchedByField` names the fact that alone separates an unmatched item from
 * some returned occurrence. An item that differs in several facts, or that only
 * repeats an occurrence already consumed, counts under no field.
 */
function match<F extends string>(kind: Comparison["kind"], fields: readonly F[], returned: Facts<F>[], shown: Facts<F>[]): Comparison {
  const key = (facts: Facts<F>, except?: F) => {
    const kept = fields.filter((field) => field !== except);
    return kept.every((field) => facts[field] !== undefined) ? JSON.stringify(kept.map((field) => facts[field])) : undefined;
  };
  const pool = new Map<string, number>();
  const others = new Map<F, Set<string>>(fields.map((field) => [field, new Set<string>()]));
  for (const facts of returned) {
    const k = key(facts);
    if (k !== undefined) pool.set(k, (pool.get(k) ?? 0) + 1);
    for (const field of fields) {
      const rest = key(facts, field);
      if (rest !== undefined) others.get(field)!.add(rest);
    }
  }
  const returnedKeys = new Set(pool.keys());
  let matched = 0;
  const unmatchedByField = Object.fromEntries(fields.map((field) => [field, 0])) as Record<F, number>;
  for (const facts of shown) {
    const k = key(facts);
    const left = k === undefined ? 0 : (pool.get(k) ?? 0);
    if (left > 0) {
      pool.set(k!, left - 1);
      matched += 1;
    } else if (k === undefined || !returnedKeys.has(k)) {
      for (const field of fields) {
        const rest = key(facts, field);
        if (rest !== undefined && others.get(field)!.has(rest)) unmatchedByField[field] += 1;
      }
    }
  }
  const unmatched = shown.length - matched;
  // Nothing shown is nothing verified, not a match.
  const verdict: Verdict = shown.length === 0 ? "unavailable" : unmatched === 0 ? "match" : "mismatch";
  return { kind, verdict, returned: returned.length, shown: shown.length, matched, unmatched, unmatchedByField };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const fact = (value: unknown): string | undefined => (value === undefined ? undefined : JSON.stringify(value));
const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const positive = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined);
const currencyCode = (value: unknown): string | undefined => (typeof value === "string" && /^[A-Z]{3}$/.test(value) ? value : undefined);

/** A booking link is shown only as given, and only when it is an absolute https URL without credentials, whitespace or control characters. */
function eligibleLink(value: unknown): string | undefined {
  if (typeof value !== "string" || /[\s\x00-\x1f\x7f]/.test(value)) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname && !url.username && !url.password ? value : undefined;
  } catch {
    return undefined;
  }
}

// --- Hotels ---

const HOTEL_FIELDS = ["name", "link", "amount", "unit"] as const;
type HotelField = (typeof HOTEL_FIELDS)[number];

/** The stay's currency: the first one Expedia gave, the price's own before the response's; anything but a three-letter code is unverified, never a fallback. */
function stayCurrency(result: StayResult, response: SearchStaysResponse): string | undefined {
  const given = [result.price?.currency, response.currency].find((value) => value !== undefined && value !== null && value !== "");
  return currencyCode(given);
}

function expectedHotel(result: unknown, response: SearchStaysResponse): Facts<HotelField> {
  if (!isRecord(result)) return { name: undefined, link: undefined, amount: undefined, unit: undefined };
  const stay = result as unknown as StayResult;
  const name = typeof stay.name === "string" && stay.name.trim() ? stay.name : undefined;
  const price = isRecord(stay.price) ? stay.price : undefined;
  const total = positive(price?.amount_total_inclusive);
  let amount: unknown = "no price shown", unit: unknown = null;
  if (total !== undefined) {
    const code = stayCurrency(stay, response);
    amount = String(total);
    unit = code ? `${code} total for the stay` : "total for the stay (currency unverified)";
  }
  return { name: fact(name), link: fact(eligibleLink(stay.deeplink_url) ?? null), amount: fact(amount), unit: fact(unit) };
}

function shownHotel(card: unknown): Facts<HotelField> {
  if (!isRecord(card)) return { name: undefined, link: undefined, amount: undefined, unit: undefined };
  const price = card.price;
  const priced = isRecord(price);
  return {
    name: fact(str(card.name)),
    link: fact(card.link === undefined ? null : str(card.link)),
    amount: fact(price === "no price shown" ? price : priced ? str(price.amount) : undefined),
    unit: fact(price === "no price shown" ? null : priced ? str(price.unit) : undefined),
  };
}

function compareStays(raw: SearchStaysResponse, shown: readonly ShownHotel[]): Comparison {
  if (!isRecord(raw) || !Array.isArray(raw.results) || !Array.isArray(shown)) return { kind: "stays", verdict: "unavailable" };
  return match(
    "stays",
    HOTEL_FIELDS,
    raw.results.map((result) => expectedHotel(result, raw)),
    shown.map(shownHotel),
  );
}

// --- Flights ---

const FLIGHT_FIELDS = ["flightNumber", "carrier", "airports", "times", "cash", "currency", "link"] as const;
type FlightField = (typeof FLIGHT_FIELDS)[number];

/**
 * A schedule time as written: the local clock to the second (seconds default
 * to zero; zero fractions dropped) and its offset, with Z as +00:00. A time
 * without an offset is a different fact from one with an offset, so a shown
 * time that lost Expedia's offset does not match. Unrecognized text is kept verbatim.
 */
function time(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:\d{2})?$/.exec(value);
  if (!m) return value;
  const fraction = m[3] && /[1-9]/.test(m[3]) ? `.${m[3].replace(/0+$/, "")}` : "";
  const offset = m[4] === "Z" ? "+00:00" : (m[4] ?? "");
  return `${m[1]}:${m[2] ?? "00"}${fraction}${offset}`;
}

interface Segment {
  carrier?: string;
  flightNumber?: string;
  from?: string;
  to?: string;
  departure?: string;
  arrival?: string;
}

const trimmed = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);

// The airline designator that leads a flight number: two characters with at
// least one letter, or three letters, where the flight digits follow, directly
// or after spaces or hyphens.
const LEADING_DESIGNATOR = /^([A-Z][A-Z0-9]|[0-9][A-Z]|[A-Z]{3})(?=[\s-]*[0-9])/;

/**
 * The marketing carrier Expedia states for a segment: the carrier the segment
 * supplies, else the designator that leads the segment's own flight number.
 * The offer's airline is never used, since one offer may mix carriers. A
 * segment with neither states no carrier, and so can match nothing shown.
 */
function statedCarrier(supplied: unknown, flightNumber: string | undefined): string | undefined {
  if (supplied !== undefined && supplied !== null) return trimmed(supplied);
  return flightNumber === undefined ? undefined : LEADING_DESIGNATOR.exec(flightNumber)?.[1];
}

function rawSegments(leg: unknown): Segment[] | undefined {
  if (!isRecord(leg) || !Array.isArray(leg.segments) || !leg.segments.length) return undefined;
  return leg.segments.map((s: unknown) => {
    if (!isRecord(s)) return {};
    const segment = s as unknown as RawSegment;
    const flightNumber = trimmed(segment.flight_number);
    return {
      carrier: statedCarrier(segment.carrier, flightNumber),
      flightNumber,
      from: str(segment.departure_airport),
      to: str(segment.arrival_airport),
      departure: time(segment.departure_time),
      arrival: time(segment.arrival_time),
    };
  });
}

function shownSegments(segments: unknown): Segment[] | undefined {
  if (!Array.isArray(segments) || !segments.length) return undefined;
  return segments.map((s: unknown) =>
    isRecord(s)
      ? {
          carrier: str(s.marketingAirline),
          flightNumber: str(s.flightNumber),
          from: str(s.origin),
          to: str(s.destination),
          departure: time(s.departure),
          arrival: time(s.arrival),
        }
      : {},
  );
}

/** One fact across the outbound and return segments, in order; undefined if any segment lacks it. */
function legFact(outbound: Segment[] | undefined, back: Segment[] | null | undefined, pick: (s: Segment) => unknown[]): string | undefined {
  if (outbound === undefined || back === undefined) return undefined;
  const legs = back === null ? [outbound] : [outbound, back];
  const values = legs.map((leg) => leg.map(pick));
  return values.every((leg) => leg.every((segment) => segment.every((value) => value !== undefined))) ? JSON.stringify(values) : undefined;
}

function scheduleFacts(outbound: Segment[] | undefined, back: Segment[] | null | undefined): Pick<Facts<FlightField>, "flightNumber" | "carrier" | "airports" | "times"> {
  return {
    flightNumber: legFact(outbound, back, (s) => [s.flightNumber]),
    carrier: legFact(outbound, back, (s) => [s.carrier]),
    airports: legFact(outbound, back, (s) => [s.from, s.to]),
    times: legFact(outbound, back, (s) => [s.departure, s.arrival]),
  };
}

function expectedFare(result: unknown, response: SearchFlightsResponse): Facts<FlightField> {
  const offer = isRecord(result) ? (result as unknown as FlightResult) : undefined;
  const hasReturn = offer?.return !== undefined && offer?.return !== null;
  const schedule = scheduleFacts(rawSegments(offer?.outbound), hasReturn ? rawSegments(offer?.return) : null);
  const price = isRecord(offer?.price) ? offer.price : undefined;
  const cash = positive(price?.amount_per_person);
  const currency = cash === undefined ? undefined : (currencyCode(price?.currency) ?? currencyCode(response.currency));
  return {
    ...schedule,
    cash: fact(cash ?? null),
    currency: fact(currency ?? null),
    link: fact((offer && eligibleLink(offer.deeplink_url)) ?? null),
  };
}

function shownFares(option: unknown): Facts<FlightField>[] {
  if (!isRecord(option) || !Array.isArray(option.fares)) return [{ flightNumber: undefined, carrier: undefined, airports: undefined, times: undefined, cash: undefined, currency: undefined, link: undefined }];
  const schedule = scheduleFacts(shownSegments(option.segments), option.returnSegments === undefined ? null : shownSegments(option.returnSegments));
  return option.fares.map((fare: unknown) => {
    const valid = isRecord(fare);
    const cash = valid ? fare.cash : undefined, currency = valid ? fare.currency : undefined, link = valid ? fare.link : undefined;
    return {
      ...schedule,
      // Only an absent cash is "no cash". A non-finite number is not a fact: serialized, it would read as absent.
      cash: valid ? fact(cash === undefined ? null : typeof cash === "number" && Number.isFinite(cash) ? cash : undefined) : undefined,
      currency: valid ? fact(currency === undefined ? null : str(currency)) : undefined,
      link: valid ? fact(link === undefined ? null : str(link)) : undefined,
    };
  });
}

/** Each shown fare must bind one unconsumed returned offer with the same ordered outbound and return segments and the same fare facts. */
function compareFlights(raw: SearchFlightsResponse, shown: readonly ShownFlightOption[]): Comparison {
  if (!isRecord(raw) || !Array.isArray(raw.results) || !Array.isArray(shown)) return { kind: "flights", verdict: "unavailable" };
  return match(
    "flights",
    FLIGHT_FIELDS,
    raw.results.map((result) => expectedFare(result, raw)),
    shown.flatMap(shownFares),
  );
}
