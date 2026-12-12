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
    ["base total instead of the inclusive total", card("Alder Inn", "280"), "amount"],
    ["wrong currency", card("Alder Inn", "322.5", "EUR total for the stay"), "unit"],
    ["wrong link", card("Alder Inn", "322.5", undefined, "https://www.expedia.com/h/Alder-Inn?x=2"), "link"],
    ["missing link", card("Alder Inn", "322.5", undefined, ""), "link"],
    ["a price where none was given", card("Cedar Lodge", "0"), null],
    ["wrong name", card("Alder  Inn", "322.5", undefined, "https://www.expedia.com/h/Alder-Inn?x=1"), "name"],
  ];
  for (const [label, shown, field] of mutations) {
    it(`detects ${label}`, (t) => {
      const result = stays(t, three, [faithful[1], shown]);
      assert.equal(result.verdict, "mismatch");
      assert.deepEqual([result.matched, result.unmatched], [1, 1]);
      assert.deepEqual(result.unmatchedByField, { name: 0, link: 0, amount: 0, unit: 0, ...(field ? { [field]: 1 } : {}) });
    });
  }

  it("does not accept a card that was not read", (t) => {
    const shown = { ...card("Alder Inn", "322.5"), price: "not read" };
    assert.equal(stays(t, three, [shown]).verdict, "mismatch");
  });

  it("consumes each returned occurrence once; duplicates are separate occurrences", (t) => {
    const twice = staysResponse([stay("Alder Inn"), stay("Alder Inn")]);
    assert.equal(stays(t, twice, [card("Alder Inn", "322.5"), card("Alder Inn", "322.5")]).verdict, "match");
    const once = staysResponse([stay("Alder Inn")]);
    const result = stays(t, once, [card("Alder Inn", "322.5"), card("Alder Inn", "322.5")]);
    assert.deepEqual([result.verdict, result.matched, result.unmatched], ["mismatch", 1, 1]);
  });

  it("expects no link when the given one is not an eligible https link", (t) => {
    for (const link of ["http://www.expedia.com/h/1", "https://user:pw@www.expedia.com/h/1", "https://www.expedia.com/h/ 1", "https://www.expedia.com/h/\u00071", "/h/1", "not a url"]) {
      const raw = staysResponse([stay("Alder Inn", { deeplink_url: link })]);
      assert.equal(stays(t, raw, [card("Alder Inn", "322.5", undefined, "")]).verdict, "match", link);
      assert.equal(stays(t, raw, [card("Alder Inn", "322.5", undefined, link)]).verdict, "mismatch", link);
    }
  });

  it("keeps an eligible link exactly as given", (t) => {
    const link = "https://www.expedia.com/h/Alder-Inn?b=2&a=1#top";
    const raw = staysResponse([stay("Alder Inn", { deeplink_url: link })]);
    assert.equal(stays(t, raw, [card("Alder Inn", "322.5", undefined, link)]).verdict, "match");
    assert.equal(stays(t, raw, [card("Alder Inn", "322.5", undefined, new URL(link).href.replace("?b=2&a=1", "?a=1&b=2"))]).verdict, "mismatch");
  });

  it("takes the first currency given, the price's before the response's", (t) => {
    const fallback = staysResponse([stay("Alder Inn", { price: { amount_total_inclusive: 322.5, currency: null } })], "CAD");
    assert.equal(stays(t, fallback, [card("Alder Inn", "322.5", "CAD total for the stay")]).verdict, "match");
    const empty = staysResponse([stay("Alder Inn", { price: { amount_total_inclusive: 322.5, currency: "" } })], "CAD");
    assert.equal(stays(t, empty, [card("Alder Inn", "322.5", "CAD total for the stay")]).verdict, "match");
    const none = staysResponse([stay("Alder Inn", { price: { amount_total_inclusive: 322.5 } })], null);
    assert.equal(stays(t, none, [card("Alder Inn", "322.5", "total for the stay (currency unverified)")]).verdict, "match");
    assert.equal(stays(t, none, [card("Alder Inn", "322.5", "USD total for the stay")]).verdict, "mismatch");
  });

  it("treats an invalid price currency as unverified, not as the response's", (t) => {
    const raw = staysResponse([stay("Alder Inn", { price: { amount_total_inclusive: 322.5, currency: "usd" } })], "USD");
    assert.equal(stays(t, raw, [card("Alder Inn", "322.5", "total for the stay (currency unverified)")]).verdict, "match");
    assert.equal(stays(t, raw, [card("Alder Inn", "322.5", "USD total for the stay")]).verdict, "mismatch");
  });

  it("expects no price for a missing, zero, negative or non-finite inclusive total", (t) => {
    for (const total of [undefined, null, 0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const raw = staysResponse([stay("Alder Inn", { price: { amount_per_night: 140, amount_total: 280, amount_total_inclusive: total, currency: "USD" } })]);
      assert.equal(stays(t, raw, [card("Alder Inn", null)]).verdict, "match", String(total));
      assert.equal(stays(t, raw, [card("Alder Inn", "280")]).verdict, "mismatch", String(total));
    }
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
    ["wrong airport", mutate((o) => (o.segments[0]!.destination = "PAE")), "airports", 2],
    ["return segments out of order", mutate((o) => o.returnSegments!.reverse()), null, 2],
    ["a missing return", mutate((o) => delete o.returnSegments), null, 2],
    ["a dropped connection", mutate((o) => o.segments.pop()), null, 2],
  ];
  for (const [label, shown, field, unmatched] of mutations) {
    it(`detects ${label}`, (t) => {
      const result = flights(t, raw, shown);
      assert.deepEqual([result.verdict, result.matched, result.unmatched], ["mismatch", 2 - unmatched, unmatched]);
      const none = { flightNumber: 0, carrier: 0, airports: 0, times: 0, cash: 0, currency: 0, link: 0 };
      assert.deepEqual(result.unmatchedByField, { ...none, ...(field ? { [field]: unmatched } : {}) });
    });
  }

  it("compares the full flight number exactly after outer trimming", (t) => {
    const cases: [string, string, "match" | "mismatch"][] = [
      ["AA12", "AA123", "mismatch"],
      ["AA123", "AA12", "mismatch"],
      ["12", "AS12", "mismatch"],
      ["AA 12", "AA12", "mismatch"],
      [" AA12 ", "AA12", "match"],
    ];
    for (const [given, shown, verdict] of cases) {
      const source = offer("a", { outbound: { ...a.outbound, segments: [segment(given, "SEA", "PDX", "2027-02-10T08:05", "2027-02-10T09:00"), a.outbound.segments[1]!] } });
      const display = option(source, [fare(215, "USD", "https://www.expedia.com/f/a")]);
      display.segments[0]!.flightNumber = shown;
      assert.equal(flights(t, flightsResponse([source]), [display]).verdict, verdict, `${given} vs ${shown}`);
    }
  });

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

  it("expects no cash and no currency without a positive per-person amount", (t) => {
    for (const price of [null, undefined, { amount_total: 430, currency: "USD" }, { amount_per_person: 0, currency: "USD" }, { amount_per_person: Number.NaN, currency: "USD" }]) {
      const source = offer("a", { price });
      const response = flightsResponse([source]);
      assert.equal(flights(t, response, [option(source, [fare(undefined, undefined, "https://www.expedia.com/f/a")])]).verdict, "match");
      assert.equal(flights(t, response, [option(source, [fare(430, "USD", "https://www.expedia.com/f/a")])]).verdict, "mismatch");
      const currencyOnly = option(source, [{ ...fare(undefined, undefined, "https://www.expedia.com/f/a"), currency: "USD" }]);
      assert.equal(flights(t, response, [currencyOnly]).verdict, "mismatch");
    }
  });

  it("never reads a non-finite shown cash as absent cash", (t) => {
    const unpriced = offer("a", { price: null });
    const response = flightsResponse([unpriced]);
    for (const cash of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const result = flights(t, response, [option(unpriced, [fare(cash, undefined, "https://www.expedia.com/f/a")])]);
      assert.deepEqual([result.verdict, result.matched, result.unmatched], ["mismatch", 0, 1], String(cash));
      assert.equal(result.unmatchedByField.cash, 1, String(cash));
    }
    // An absent cash alone is the "no cash" fact.
    assert.equal(flights(t, response, [option(unpriced, [fare(undefined, undefined, "https://www.expedia.com/f/a")])]).verdict, "match");
  });

  it("uses a valid price currency, then a valid response currency, else none", (t) => {
    const cases: [string | null | undefined, string | null, string | undefined][] = [
      ["EUR", "USD", "EUR"],
      ["eur", "USD", "USD"],
      [null, "CAD", "CAD"],
      [undefined, "usd", undefined],
      ["", null, undefined],
    ];
    for (const [priceCurrency, responseCurrency, expected] of cases) {
      const source = offer("a", { price: { amount_per_person: 215, currency: priceCurrency } });
      const response = flightsResponse([source], responseCurrency);
      assert.equal(flights(t, response, [option(source, [fare(215, expected, "https://www.expedia.com/f/a")])]).verdict, "match", String(priceCurrency));
      assert.equal(flights(t, response, [option(source, [fare(215, "USD", "https://www.expedia.com/f/a")])]).verdict, expected === "USD" ? "match" : "mismatch", String(priceCurrency));
    }
  });

  it("expects no link when the given one is not eligible", (t) => {
    const source = offer("a", { deeplink_url: "https://u:p@www.expedia.com/f/a" });
    const response = flightsResponse([source]);
    assert.equal(flights(t, response, [option(source, [fare(215, "USD", undefined)])]).verdict, "match");
    assert.equal(flights(t, response, [option(source, [fare(215, "USD", "https://u:p@www.expedia.com/f/a")])]).verdict, "mismatch");
  });

  it("consumes each offer once; identical offers are separate occurrences", (t) => {
    const twin = offer("a");
    const shown = [option(a, [fare(215, "USD", "https://www.expedia.com/f/a")]), option(a, [fare(215, "USD", "https://www.expedia.com/f/a")])];
    assert.equal(flights(t, flightsResponse([a, twin]), shown).verdict, "match");
    const result = flights(t, flightsResponse([a]), shown);
    assert.deepEqual([result.verdict, result.matched, result.unmatched], ["mismatch", 1, 1]);
    assert.ok(Object.values(result.unmatchedByField).every((count) => count === 0));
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

  it("keeps each segment's own designator where an offer mixes carriers", (t) => {
    // On an outbound segment, then on a return segment.
    for (const index of [1, 2]) {
      const mixed = observed((segments) => (segments[index]!.flight_number = "UA200"));
      const response = flightsResponse([mixed]);
      const carriers = ["AS", "AS", "AS", "AS"];
      carriers[index] = "UA";
      const result = flights(t, response, claiming(mixed, carriers));
      assert.deepEqual([result.verdict, result.matched, result.unmatched], ["match", 1, 0], String(index));
      // The offer's airline is not the carrier of every segment.
      const all = flights(t, response, claiming(mixed));
      assert.deepEqual([all.verdict, all.matched, all.unmatched], ["mismatch", 0, 1], String(index));
      assert.equal(all.unmatchedByField.carrier, 1, String(index));
      // Nor does the other carrier belong to a different segment.
      assert.equal(flights(t, response, claiming(mixed, [...carriers].reverse())).verdict, "mismatch", String(index));
    }
    // The offer's airline neither supplies nor overrides a segment's carrier.
    for (const airline of [undefined, null, {}, { code: "" }, { code: "UA" }, { code: 12 }]) {
      const source = observed(undefined, { airline: airline as unknown as FlightResult["airline"] });
      const response = flightsResponse([source]);
      const result = flights(t, response, claiming(source));
      assert.deepEqual([result.verdict, result.matched, result.unmatched], ["match", 1, 0], String(JSON.stringify(airline)));
      assert.equal(flights(t, response, claiming(source, "UA")).verdict, "mismatch", String(JSON.stringify(airline)));
    }
  });

  it("keeps a carrier the segment supplies over its flight number's designator", (t) => {
    const source = offer("a", { outbound: { ...a.outbound, stops: 0, segments: [segment("AS12", "SEA", "SFO", "2027-02-10T08:05", "2027-02-10T10:20", "QX")] }, return: undefined });
    const response = flightsResponse([source]);
    assert.equal(flights(t, response, [option(source, [fare(215, "USD", "https://www.expedia.com/f/a")])]).verdict, "match");
    assert.equal(flights(t, response, claiming(source)).verdict, "mismatch");
    // A supplied but blank carrier is not a missing one: the designator does not stand in.
    const blank = observed((segments) => (segments[0]!.carrier = "  "));
    assert.equal(flights(t, flightsResponse([blank]), claiming(blank)).verdict, "mismatch");
  });

  it("states no carrier for a flight number that leads with no designator", (t) => {
    // A bare number, no digits, four letters, lower case, another separator.
    for (const number of ["340", "AS", "ASXY340", "as340", "AS/340"]) {
      // On an outbound segment, then on a return segment: one leg never vouches for the other.
      for (const index of [1, 2]) {
        const source = observed((segments) => (segments[index]!.flight_number = number));
        const result = flights(t, flightsResponse([source]), claiming(source));
        assert.deepEqual([result.verdict, result.matched, result.unmatched], ["mismatch", 0, 1], `${number} at ${index}`);
      }
    }
  });
});

// --- Record ---

describe("private record", () => {
  it("keeps only closed metadata, ordered stages and counts, in private files", (t) => {
    const root = folder(t);
    const record = startRecord({ tool: "hotel", operation: "search", profile: "travel_1" }, root);
    const running = saved(root)!;
    assert.equal(running.record.status, "running");
    record.stage("saved-access-expired");
    record.stage("verification-requested");
    for (const value of ["person@example.test", "tok-SENTINEL", "482913", "content-returned ", "saved-access-absent\n", "__proto__", "toString"]) record.stage(value as never);
    record.stage(42 as never);
    record.stage("mail-code-found");
    record.stage("code-submitted");
    record.stage("content-returned");
    record.stays(staysResponse([stay("Sentinel Harbor Hotel", { deeplink_url: "https://www.expedia.com/h/SENTINEL-LINK" })]), [card("Sentinel Harbor Hotel", "322.5", undefined, "https://www.expedia.com/h/SENTINEL-LINK")]);
    assert.equal(record.finish(), true);
    const { text, record: saved_, directory, file } = saved(root)!;
    assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(fs.readdirSync(directory), ["record.json"]);
    assert.deepEqual(Object.keys(saved_).sort(), ["comparisons", "droppedComparisons", "droppedStages", "finishedAt", "invalidStages", "operation", "pid", "profile", "stages", "startedAt", "status", "tool", "version"]);
    assert.deepEqual(
      [saved_.tool, saved_.operation, saved_.profile, saved_.pid, saved_.status, saved_.invalidStages],
      ["hotel", "search", "travel_1", process.pid, "complete", 8],
    );
    assert.deepEqual(saved_.stages.map((s: { stage: string }) => s.stage), ["saved-access-expired", "verification-requested", "mail-code-found", "code-submitted", "content-returned"]);
    assert.equal(saved_.comparisons[0].verdict, "match");
    for (const secret of ["Sentinel", "SENTINEL", "322", "example.test", "tok-", "482913", "expedia.com", "USD", "Harbor"]) assert.ok(!text.includes(secret), secret);
  });

  it("writes no flight schedule, number, amount or link", (t) => {
    const source = offer("SENTINELOFFER", { deeplink_url: "https://www.expedia.com/f/SENTINELLINK", price: { amount_per_person: 987.65, currency: "USD" } });
    const { text } = recorded(t, "flight", (record) => record.flights(flightsResponse([source]), [option(source, [fare(987.65, "USD", "https://www.expedia.com/f/SENTINELLINK")])]));
    for (const secret of ["SENTINEL", "987", "AS12", "AS340", "SEA", "PDX", "2027-02-10T08", "expedia.com", "USD"]) assert.ok(!text.includes(secret), secret);
  });

  it("ignores calls after finish", (t) => {
    const root = folder(t);
    const record = startRecord({ tool: "flight", operation: "search", profile: "p" }, root);
    assert.equal(record.finish(), true);
    record.stage("content-returned");
    record.flights(flightsResponse([]), []);
    assert.equal(record.finish(), false);
    const { record: saved_ } = saved(root)!;
    assert.deepEqual([saved_.stages, saved_.comparisons], [[], []]);
  });

  it("records a dotted profile name", (t) => {
    const root = folder(t);
    assert.equal(startRecord({ tool: "flight", operation: "search", profile: "lifeng.wei" }, root).finish(), true);
    assert.equal(saved(root)!.record.profile, "lifeng.wei");
  });

  it("writes nothing for an invalid start", (t) => {
    const root = folder(t);
    for (const start of [
      { tool: "flight", operation: "search", profile: "Travel" },
      { tool: "flight", operation: "search", profile: "../x" },
      { tool: "flight", operation: "search", profile: "lifeng..wei" },
      { tool: "flight", operation: "search", profile: "lifeng.wei\n" },
      { tool: "train", operation: "search", profile: "p" },
      { tool: "hotel", operation: "book", profile: "p" },
    ]) {
      const record = startRecord(start as never, root);
      record.stage("content-returned");
      assert.equal(record.finish(), false);
    }
    assert.deepEqual(fs.readdirSync(root), []);
  });

  it("marks an unusable comparison unavailable without throwing", (t) => {
    const hostile = new Proxy({}, { get: () => { throw new Error("boom"); } });
    const root = folder(t);
    const record = startRecord({ tool: "flight", operation: "search", profile: "p" }, root);
    record.flights(hostile as never, []);
    record.flights(flightsResponse([offer("a")]), null as never);
    record.stays({ results: "x" } as never, []);
    assert.equal(record.finish(), true);
    assert.deepEqual(saved(root)!.record.comparisons.map((c: { verdict: string }) => c.verdict), ["unavailable", "unavailable", "unavailable"]);
  });

  it("is missing, never complete, when it cannot be written", (t) => {
    const missing = startRecord({ tool: "hotel", operation: "search", profile: "p" }, path.join(folder(t), "absent"));
    missing.stage("content-returned");
    assert.equal(missing.finish(), false);

    const root = folder(t);
    const target = folder(t);
    const link = path.join(root, "linked");
    fs.symlinkSync(target, link);
    const viaLink = startRecord({ tool: "hotel", operation: "search", profile: "p" }, link);
    assert.equal(viaLink.finish(), false);
    assert.deepEqual(fs.readdirSync(target), []);

    const failing = folder(t);
    const record = startRecord({ tool: "hotel", operation: "search", profile: "p" }, failing);
    const { file } = saved(failing)!;
    fs.mkdirSync(`${file}.next`);
    record.stage("content-returned");
    assert.equal(record.finish(), false);
    assert.equal(saved(failing)!.record.status, "running");
  });
});
