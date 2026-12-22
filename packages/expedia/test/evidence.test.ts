import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, type TestContext } from "node:test";

import type { FlightOption } from "../../flight-harness/src/types.js";
import type { SearchHotel } from "../../hotel-harness/src/layers/reader.js";
import { startRecord, type EvidenceRecord, type ShownFlightOption, type ShownHotel } from "../src/evidence.js";
import type { FlightResult, SearchFlightsResponse, SearchStaysResponse, StayResult } from "../src/types.js";

// Implementation checks only. Every value below is generated test data, not a
// provider payload; records go to private folders under the checkout's ignored
// .dev/, never the protected runs folder or a system temporary directory.

const projectRoot = fileURLToPath(new URL("../../../", import.meta.url));
const WORK = path.join(projectRoot, ".dev", "expedia-evidence-tests");
let sequence = 0;

// The harness result types are assignable to the recorder's structural ones.
const hotelCards: readonly ShownHotel[] = [] as SearchHotel[];
const flightOptions: readonly ShownFlightOption[] = [] as FlightOption[];
void hotelCards;
void flightOptions;

function folder(t: TestContext): string {
  const directory = path.join(WORK, `node-${process.pid}-${++sequence}`);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

interface Saved {
  text: string;
  record: any;
  directory: string;
  file: string;
}

function saved(root: string): Saved | undefined {
  const runs = fs.readdirSync(root);
  if (!runs.length) return undefined;
  assert.equal(runs.length, 1);
  const directory = path.join(root, runs[0]!);
  const file = path.join(directory, "record.json");
  const text = fs.readFileSync(file, "utf8");
  return { text, record: JSON.parse(text), directory, file };
}

function recorded(t: TestContext, tool: "flight" | "hotel", use: (record: EvidenceRecord) => void): Saved {
  const root = folder(t);
  const record = startRecord({ tool, operation: "search", profile: "travel_1" }, root);
  use(record);
  assert.equal(record.finish(), true);
  return saved(root)!;
}

const stays = (t: TestContext, raw: SearchStaysResponse, shown: unknown) =>
  recorded(t, "hotel", (record) => record.stays(raw, shown as ShownHotel[])).record.comparisons[0];
const flights = (t: TestContext, raw: SearchFlightsResponse, shown: unknown) =>
  recorded(t, "flight", (record) => record.flights(raw, shown as ShownFlightOption[])).record.comparisons[0];

// --- Hotel fixtures ---

function stay(name: string, over: Partial<StayResult> = {}): StayResult {
  return {
    property_id: `p-${name}`,
    name,
    property_type: "HOTEL",
    neighborhood: "Harbor",
    star_rating: 4,
    guest_rating: { score: 8.6, scale: 10, review_count: 120 },
    price: { amount_per_night: 140, amount_total: 280, amount_total_inclusive: 322.5, currency: "USD", taxes_included: true },
    free_cancellation: true,
    amenities: [],
    thumbnail_url: "https://images.example.test/x.jpg",
    deeplink_url: `https://www.expedia.com/h/${name.replace(/\s/g, "-")}?x=1`,
    geo: { lat: 0, lng: 0 },
    ...over,
  };
}

function staysResponse(results: StayResult[], currency: string | null = "USD"): SearchStaysResponse {
  return {
    request_id: "r",
    trace_id: "t",
    cached: false,
    cache_ttl_seconds: 0,
    check_in: "2027-02-10",
    check_out: "2027-02-12",
    nights: 2,
    party: { adults: 2, children: 0 },
    currency,
    result_count: results.length,
    total_available: results.length,
    warnings: [],
    results,
  };
}

// What the hotel tool's existing contract shows for each stay, written out by hand.
const card = (name: string, amount: string | null, unit = "USD total for the stay", link: string | undefined = `https://www.expedia.com/h/${name.replace(/\s/g, "-")}?x=1`): SearchHotel => ({
  name,
  location: "Harbor",
  price: amount === null ? "no price shown" : { amount, unit, taxes: "taxes and fees included per Expedia", label: "as listed" },
  ...(link ? { link } : {}),
});

describe("hotel comparison", () => {
  const three = staysResponse([stay("Alder Inn"), stay("Birch House", { price: { amount_total_inclusive: 410, currency: "EUR" } }), stay("Cedar Lodge", { price: null })]);
  const faithful = [card("Alder Inn", "322.5"), card("Birch House", "410", "EUR total for the stay"), card("Cedar Lodge", null)];

  it("matches the cards a faithful display shows", (t) => {
    const { at, ...result } = stays(t, three, faithful);
    assert.ok(Number.isFinite(Date.parse(at)));
    assert.deepEqual(result, {
      kind: "stays",
      verdict: "match",
      returned: 3,
      shown: 3,
      matched: 3,
      unmatched: 0,
      unmatchedByField: { name: 0, link: 0, amount: 0, unit: 0 },
    });
  });

  it("matches a filtered subset", (t) => {
    const result = stays(t, three, [faithful[1]]);
    assert.equal(result.verdict, "match");
    assert.deepEqual([result.returned, result.shown, result.matched], [3, 1, 1]);
  });

  it("reports nothing shown as unavailable, not a match", (t) => {
    assert.equal(stays(t, three, []).verdict, "unavailable");
  });

  // The field names the fact a single change alters; null where several facts change.
  const mutations: [string, SearchHotel, string | null][] = [
    ["wrong total", card("Alder Inn", "322"), "amount"],
    ["nightly amount instead of the inclusive total", card("Alder Inn", "140"), "amount"],
    ["wrong currency", card("Alder Inn", "322.5", "EUR total for the stay"), "unit"],
    ["wrong link", card("Alder Inn", "322.5", undefined, "https://www.expedia.com/h/Alder-Inn?x=2"), "link"],
  ];
  for (const [label, shown, field] of mutations) {
    it(`detects ${label}`, (t) => {
      const result = stays(t, three, [faithful[1], shown]);
      assert.equal(result.verdict, "mismatch");
      assert.deepEqual([result.matched, result.unmatched], [1, 1]);
      assert.deepEqual(result.unmatchedByField, { name: 0, link: 0, amount: 0, unit: 0, ...(field ? { [field]: 1 } : {}) });
    });
  }

  it("takes the first currency given, the price's before the response's", (t) => {
    const fallback = staysResponse([stay("Alder Inn", { price: { amount_total_inclusive: 322.5, currency: null } })], "CAD");
    assert.equal(stays(t, fallback, [card("Alder Inn", "322.5", "CAD total for the stay")]).verdict, "match");
    const empty = staysResponse([stay("Alder Inn", { price: { amount_total_inclusive: 322.5, currency: "" } })], "CAD");
    assert.equal(stays(t, empty, [card("Alder Inn", "322.5", "CAD total for the stay")]).verdict, "match");
    const none = staysResponse([stay("Alder Inn", { price: { amount_total_inclusive: 322.5 } })], null);
    assert.equal(stays(t, none, [card("Alder Inn", "322.5", "total for the stay (currency unverified)")]).verdict, "match");
    assert.equal(stays(t, none, [card("Alder Inn", "322.5", "USD total for the stay")]).verdict, "mismatch");
  });
});

// --- Flight fixtures ---

const segment = (flight: string, from: string, to: string, departure: string, arrival: string, carrier = "AS") => ({
  carrier,
  flight_number: flight,
  departure_airport: from,
  arrival_airport: to,
  departure_time: departure,
  arrival_time: arrival,
  duration_minutes: 60,
});

function offer(id: string, over: Partial<FlightResult> = {}): FlightResult {
  return {
    offer_id: id,
    airline: { code: "AS", name: "Alaska" },
    cabin_class: "ECONOMY",
    price: { amount_total: 430, amount_per_person: 215, currency: "USD", taxes_included: true },
    outbound: {
      departure: "2027-02-10T08:05",
      arrival: "2027-02-10T12:40",
      duration_minutes: 215,
      stops: 1,
      segments: [segment("AS12", "SEA", "PDX", "2027-02-10T08:05", "2027-02-10T09:00"), segment("AS340", "PDX", "SFO", "2027-02-10T10:30", "2027-02-10T12:40")],
    },
    return: {
      departure: "2027-02-14T15:00",
      arrival: "2027-02-14T19:10",
      duration_minutes: 250,
      stops: 1,
      segments: [segment("AS501", "SFO", "PDX", "2027-02-14T15:00", "2027-02-14T16:50"), segment("AS77", "PDX", "SEA", "2027-02-14T17:30", "2027-02-14T19:10")],
    },
    deeplink_url: `https://www.expedia.com/f/${id}`,
    baggage_included: false,
    seat_selection_included: true,
    ...over,
  };
}

function flightsResponse(results: FlightResult[], currency: string | null = "USD"): SearchFlightsResponse {
  return {
    request_id: "r",
    trace_id: "t",
    cached: false,
    cache_ttl_seconds: 0,
    origin: { code: "SEA", label: "Seattle" },
    destination: { code: "SFO", label: "San Francisco" },
    departure_date: "2027-02-10",
    return_date: "2027-02-14",
    party: { adults: 2, children: 0, infants_lap: 0, infants_seat: 0 },
    currency,
    result_count: results.length,
    warnings: [],
    results,
  };
}

// What the flight tool's existing contract shows, written out by hand.
const shownSegment = (s: ReturnType<typeof segment>, departure = `${s.departure_time}:00`, arrival = `${s.arrival_time}:00`) => ({
  marketingAirline: s.carrier,
  flightNumber: s.flight_number,
  origin: s.departure_airport,
  destination: s.arrival_airport,
  departure,
  arrival,
});

function option(source: FlightResult, fares: FlightOption["fares"]): FlightOption {
  return {
    timeBasis: "airport-local",
    segments: source.outbound.segments.map((s) => shownSegment(s as ReturnType<typeof segment>)),
    ...(source.return ? { returnSegments: source.return.segments.map((s) => shownSegment(s as ReturnType<typeof segment>)) } : {}),
    duration: "3h 35m",
    stops: source.outbound.segments.length - 1,
    fares,
  };
}

const fare = (cash: number | undefined, currency: string | undefined, link: string | undefined): FlightOption["fares"][number] => ({
  product: "ECONOMY",
  priceKind: "itinerary",
  available: true,
  ...(cash !== undefined ? { cash, ...(currency ? { currency } : {}) } : {}),
  indicators: ["taxes included"],
  ...(link ? { link } : {}),
});

describe("flight comparison", () => {
  const a = offer("a");
  const b = offer("b", { price: { amount_per_person: 260, currency: "USD" } });
  const raw = flightsResponse([a, b]);
  const faithful = [option(a, [fare(215, "USD", "https://www.expedia.com/f/a"), fare(260, "USD", "https://www.expedia.com/f/b")])];

  it("matches fares merged into one itinerary from several offers", (t) => {
    const result = flights(t, raw, faithful);
    assert.equal(result.verdict, "match");
    assert.deepEqual([result.returned, result.shown, result.matched, result.unmatched], [2, 2, 2, 0]);
  });

  it("matches a filtered subset", (t) => {
    const result = flights(t, raw, [option(a, [fare(260, "USD", "https://www.expedia.com/f/b")])]);
    assert.deepEqual([result.verdict, result.returned, result.shown], ["match", 2, 1]);
  });

  it("reports nothing shown as unavailable, not a match", (t) => {
    assert.equal(flights(t, raw, []).verdict, "unavailable");
  });

  it("does not let a merged fare borrow another offer's return", (t) => {
    const other = offer("c", {
      return: { ...a.return!, segments: [segment("AS503", "SFO", "PDX", "2027-02-14T18:00", "2027-02-14T19:50"), segment("AS79", "PDX", "SEA", "2027-02-14T20:30", "2027-02-14T22:10")] },
    });
    const result = flights(t, flightsResponse([a, other]), [option(a, [fare(215, "USD", "https://www.expedia.com/f/a"), fare(215, "USD", "https://www.expedia.com/f/c")])]);
    assert.deepEqual([result.verdict, result.matched, result.unmatched], ["mismatch", 1, 1]);
  });

  const mutate = (change: (o: FlightOption) => void): FlightOption[] => {
    const copy = structuredClone(faithful);
    change(copy[0]!);
    return copy;
  };
  // [label, shown, the fact a single change alters (null: several), unmatched fares]. A schedule
  // change alters both fares merged into the option; a fare change alters one.
  const mutations: [string, FlightOption[], string | null, number][] = [
    ["wrong price", mutate((o) => (o.fares[0]!.cash = 216)), "cash", 1],
    ["a party total shown as the per-person price", mutate((o) => (o.fares[0]!.cash = 430)), "cash", 1],
    ["wrong currency", mutate((o) => (o.fares[0]!.currency = "EUR")), "currency", 1],
    ["wrong link", mutate((o) => (o.fares[0]!.link = "https://www.expedia.com/f/z")), "link", 1],
    ["wrong departure time", mutate((o) => (o.segments[1]!.departure = "2027-02-10T10:35:00")), "times", 2],
    ["wrong flight number", mutate((o) => (o.segments[0]!.flightNumber = "AS123")), "flightNumber", 2],
    ["wrong carrier", mutate((o) => (o.segments[0]!.marketingAirline = "AA")), "carrier", 2],
    ["a missing return", mutate((o) => delete o.returnSegments), null, 2],
  ];
  for (const [label, shown, field, unmatched] of mutations) {
    it(`detects ${label}`, (t) => {
      const result = flights(t, raw, shown);
      assert.deepEqual([result.verdict, result.matched, result.unmatched], ["mismatch", 2 - unmatched, unmatched]);
      const none = { flightNumber: 0, carrier: 0, airports: 0, times: 0, cash: 0, currency: 0, link: 0 };
      assert.deepEqual(result.unmatchedByField, { ...none, ...(field ? { [field]: unmatched } : {}) });
    });
  }

  it("requires the provider's offset where it gave one", (t) => {
    const timed = offer("a", { outbound: { ...a.outbound, stops: 0, segments: [segment("AS12", "SEA", "SFO", "2027-02-10T08:05:00-08:00", "2027-02-10T10:20:00-08:00")] } });
    const lost = option(timed, [fare(215, "USD", "https://www.expedia.com/f/a")]);
    lost.segments[0]!.departure = "2027-02-10T08:05:00";
    lost.segments[0]!.arrival = "2027-02-10T10:20:00";
    const result = flights(t, flightsResponse([timed]), [lost]);
    assert.equal(result.verdict, "mismatch");
    assert.equal(result.unmatchedByField.times, 1);
    const kept = structuredClone(lost);
    kept.segments[0]!.departure = "2027-02-10T08:05:00-08:00";
    kept.segments[0]!.arrival = "2027-02-10T10:20-08:00";
    assert.equal(flights(t, flightsResponse([timed]), [kept]).verdict, "match");
  });

  it("matches a one-way offer only without return segments", (t) => {
    const oneWay = offer("a", { return: undefined });
    const response = flightsResponse([oneWay]);
    assert.equal(flights(t, response, [option(oneWay, [fare(215, "USD", "https://www.expedia.com/f/a")])]).verdict, "match");
    assert.equal(flights(t, response, [option(a, [fare(215, "USD", "https://www.expedia.com/f/a")])]).verdict, "mismatch");
  });

  // The shape the service sends: no carrier on a segment, an airline code on the
  // offer, and flight numbers that already start with a designator.
  const observed = (change: (segments: FlightResult["outbound"]["segments"]) => void = () => {}, over: Partial<FlightResult> = {}): FlightResult => {
    const source = structuredClone(offer("a", over));
    const segments = [...source.outbound.segments, ...(source.return?.segments ?? [])];
    for (const s of segments) delete (s as { carrier?: string }).carrier;
    change(segments);
    return source;
  };
  // A display that states a carrier for each segment of the offer: one for all, or one per segment in order.
  const claiming = (source: FlightResult, carrier: string | string[] = "AS"): FlightOption[] => {
    const shown = option(source, [fare(215, "USD", "https://www.expedia.com/f/a")]);
    [...shown.segments, ...(shown.returnSegments ?? [])].forEach((s, i) => (s.marketingAirline = typeof carrier === "string" ? carrier : carrier[i]!));
    return [shown];
  };

  it("takes a segment's missing carrier from its own flight number", (t) => {
    const source = observed();
    const response = flightsResponse([source]);
    const result = flights(t, response, claiming(source));
    assert.deepEqual([result.verdict, result.matched, result.unmatched], ["match", 1, 0]);
    const other = flights(t, response, claiming(source, ["AS", "UA", "AS", "AS"]));
    assert.equal(other.verdict, "mismatch");
    assert.equal(other.unmatchedByField.carrier, 1);
    // A null carrier is missing too.
    const nulled = observed((segments) => {
      for (const s of segments) (s as { carrier: string | null }).carrier = null;
    });
    assert.equal(flights(t, flightsResponse([nulled]), claiming(nulled)).verdict, "match");
    // A designator may end in a digit; the flight digits follow it.
    const digit = observed((segments) => segments.forEach((s, i) => (s.flight_number = `X9${i + 1}0`)));
    assert.equal(flights(t, flightsResponse([digit]), claiming(digit, "X9")).verdict, "match");
    assert.equal(flights(t, flightsResponse([digit]), claiming(digit, "X")).verdict, "mismatch");
    // Spaces or hyphens before the digits, a suffix letter and a long number still lead with the designator.
    for (const number of ["AS 340", "AS-340", "AS340A", "AS34012"]) {
      const varied = observed((segments) => (segments[1]!.flight_number = number));
      assert.equal(flights(t, flightsResponse([varied]), claiming(varied)).verdict, "match", number);
    }
  });
});
