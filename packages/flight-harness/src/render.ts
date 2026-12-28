import { sourceCatalog } from "./sources.js";
import { pricingHeader } from "./pricing.js";
import type { Fare, FlightOption, FlightSegment, SearchResult } from "./types.js";
function clean(text: string): string { return text.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").trim(); }
/** After the fares that were read: which cells were not, in words that never look like an unavailable fare. */
const notReadText = (option: FlightOption): string[] => (option.faresNotRead ?? []).map(cell => `${clean(cell.cabin)}: ${cell.partial ? "another fare not read" : "not read"}`);
function fareText(fare: Fare): string {
  const name = clean(fare.product) + (fare.standard ? " (Standard main)" : "");
  if (!fare.available) return `${name}: unavailable`;
  const cash = fare.cash === undefined ? undefined : !fare.currency ? `${fare.cash.toFixed(2)} (currency unverified)` : new Intl.NumberFormat("en-US", { style: "currency", currency: fare.currency! }).format(fare.cash);
  const points = fare.points === undefined ? undefined : `${fare.points.toLocaleString("en-US")} points`;
  return `${name}: ${fare.priceKind === "starting-from" ? "from " : ""}${[points, cash].filter(Boolean).join(" + ") || "price not displayed"}${fare.priceBasis ? ` · ${fare.priceBasis === "average-per-person" ? "average per person" : fare.priceBasis === "per-person" ? "per person" : "price basis unknown"}` : ""}${fare.priceScope ? ` · ${fare.priceScope}` : ""}${fare.indicators?.length ? ` (${fare.indicators.map(clean).join(", ")})` : ""}`;
}
export function renderResults(result: SearchResult, limit = result.displayLimit ?? 10): string {
  const q = result.query;
  const expedia = q.provider === "expedia";
  // A complete-itinerary source prices the whole round trip: its return leg is part of the offer, not an example.
  const complete = sourceCatalog[q.provider].flow.roundTrip === "complete-itineraries";
  // The fixed first line names whose prices these are (pricing.ts), then its one sentence.
  const pricing = result.pricing_session ? [pricingHeader(result.pricing_session), ...(result.pricing_note ? [clean(result.pricing_note)] : [])] : [];
  const lines = [...pricing, sourceCatalog[q.provider].name + " — " + q.origin + " to " + q.destination,
    `${q.depart}${q.returnDate ? `–${q.returnDate}` : ""} · ${q.adults} adult(s), ${q.children} child(ren) · ${q.points ? "Points" : "Cash"} · Profile: ${q.profile || "none"}`];
  const stopsText = (segments: FlightSegment[]) => segments.length - 1 === 0 ? "Nonstop" : `${segments.length - 1} stop(s)`;
  // Expedia's flight number can be bare digits. Its carrier is then added exactly as supplied;
  // a number that already starts with that carrier is left alone, and no name is inferred.
  const carrierNote = (s: FlightSegment) => expedia && clean(s.marketingAirline) && !clean(s.flightNumber).toUpperCase().startsWith(clean(s.marketingAirline).toUpperCase()) ? ` · Carrier ${clean(s.marketingAirline)}` : "";
  const segmentLine = (s: FlightSegment) => `   ${s.origin} ${clean(s.departure)}–${s.destination} ${clean(s.arrival)}${s.operatingAirline ? ` · Operated by ${clean(s.operatingAirline)}` : ""}${carrierNote(s)}`;
  const group = (name: string, flights: FlightOption[]) => {
    lines.push("", `${name} (${flights.length} options)`);
    flights.slice(0, limit).forEach((f, i) => {
      if (!f.fares.length && f.faresNotRead && (i === 0 || flights[i - 1]!.fares.length)) lines.push("Not confirmed to match, as their fares were not read:");
      const shown = result.query.outboundFlight && f.returnSegments ? f.returnSegments : f.segments;
      const shownDuration = result.query.outboundFlight && f.returnDurationMinutes !== undefined ? Math.floor(f.returnDurationMinutes / 60) + "h " + (f.returnDurationMinutes % 60) + "m" : f.duration;
      lines.push(`${i + 1}. ${shown.map(s => clean(s.flightNumber)).join(" / ")} · ${stopsText(shown)} · ${clean(shownDuration)}`);
      if (shown === f.returnSegments ? f.returnDetailsNotRead : f.detailsNotRead) {
        const first = shown[0]!, last = shown.at(-1)!;
        lines.push(`   ${first.origin} ${clean(first.departure)}–${last.destination} ${clean(last.arrival)} · Details not read: ${shown.length > 1 ? "connection airports, layovers and " : ""}operating airline`);
      } else for (const s of shown) lines.push(segmentLine(s));
      if (f.returnSegments && !result.query.outboundFlight) {
        if (complete) {
          lines.push(`   Return: ${f.returnSegments.map(s => clean(s.flightNumber)).join(" / ")} · ${stopsText(f.returnSegments)}${f.returnDurationMinutes === undefined ? "" : ` · ${Math.floor(f.returnDurationMinutes / 60)}h ${f.returnDurationMinutes % 60}m`}`);
          for (const s of f.returnSegments) lines.push(segmentLine(s));
        } else lines.push(`   Example return pairing (not selected): ${f.returnSegments.map(s => `${clean(s.flightNumber)} · ${s.origin} ${clean(s.departure)}–${s.destination} ${clean(s.arrival)}`).join(" / ")}`);
      }
      // A source-supplied booking link belongs to one fare. When any fare has one, each
      // fare gets its own line, followed by its own link.
      if (!f.fares.some(fare => fare.link)) lines.push(`   ${[...f.fares.map(fareText), ...notReadText(f)].join("; ")}`);
      else for (const fare of f.fares) {
        lines.push(`   ${fareText(fare)}`);
        if (fare.link) lines.push(`   Book: ${clean(fare.link)}`);
      }
      if (f.fares.some(fare => fare.link)) for (const text of notReadText(f)) lines.push(`   ${text}`);
    });
    if (flights.length > limit) lines.push(`Showing first ${limit} of ${flights.length}; narrow the search for fewer results.`);
  };
  // Expedia keeps no local copy, so every result was requested from Expedia in this call.
  // A result Expedia itself served from its cache is stated in its own note.
  if (result.cache) lines.push(result.cache.source === "cache" ? `Cached snapshot from ${result.searchedAt}; not refreshed. Retained until ${result.cache.expiresAt}. Ask for a fresh search to refresh.` : "Fetched live for this request.");
  else if (expedia) lines.push("Fetched live for this request.");
  else if ([...result.outbound, ...(result.inbound ?? [])].some(f => f.faresNotRead)) lines.push("Fetched live for this request; not saved, because some fares were not read.");
  group(result.query.outboundFlight ? `Return choices for ${result.query.outboundFlight} (${result.query.outboundFare})` : result.query.returnDate ? (complete ? "Round-trip itineraries" : "Initial outbound candidates") : "Outbound", result.outbound);
  if (result.inbound) group("Return", result.inbound);
  for (const warning of result.warnings) lines.push(`Note: ${clean(warning)}`);
  lines.push("", `Searched ${result.searchedAt}. Fares may change until ticketed.`);
  return lines.join("\n");
}
