import { sourceCatalog } from "./sources.js";
import type { Fare, FlightOption, SearchResult } from "./types.js";
function clean(text: string): string { return text.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").trim(); }
function fareText(fare: Fare): string {
  if (!fare.available) return `${clean(fare.product)}: unavailable`;
  const cash = fare.cash === undefined ? undefined : !fare.currency ? `${fare.cash.toFixed(2)} (currency unverified)` : new Intl.NumberFormat("en-US", { style: "currency", currency: fare.currency! }).format(fare.cash);
  const points = fare.points === undefined ? undefined : `${fare.points.toLocaleString("en-US")} points`;
  return `${clean(fare.product)}: ${fare.priceKind === "starting-from" ? "from " : ""}${[points, cash].filter(Boolean).join(" + ") || "price not displayed"}${fare.priceBasis ? ` · ${fare.priceBasis === "average-per-person" ? "average per person" : fare.priceBasis === "per-person" ? "per person" : "price basis unknown"}` : ""}${fare.priceScope ? ` · ${fare.priceScope}` : ""}${fare.indicators?.length ? ` (${fare.indicators.map(clean).join(", ")})` : ""}`;
}
export function renderResults(result: SearchResult, limit = result.displayLimit ?? 10): string {
  const q = result.query;
  const lines = [sourceCatalog[q.provider].name + " — " + q.origin + " to " + q.destination,
    `${q.depart}${q.returnDate ? `–${q.returnDate}` : ""} · ${q.adults} adult(s), ${q.children} child(ren) · ${q.points ? "Points" : "Cash"} · Profile: ${q.profile}`];
  const group = (name: string, flights: FlightOption[]) => {
    lines.push("", `${name} (${flights.length} options)`);
    flights.slice(0, limit).forEach((f, i) => {
      const shown = result.query.outboundFlight && f.returnSegments ? f.returnSegments : f.segments;
      const shownStops = shown.length - 1;
      const shownDuration = result.query.outboundFlight && f.returnDurationMinutes !== undefined ? Math.floor(f.returnDurationMinutes / 60) + "h " + (f.returnDurationMinutes % 60) + "m" : f.duration;
      lines.push(`${i + 1}. ${shown.map(s => clean(s.flightNumber)).join(" / ")} · ${shownStops === 0 ? "Nonstop" : `${shownStops} stop(s)`} · ${clean(shownDuration)}`);
      for (const s of shown) lines.push(`   ${s.origin} ${clean(s.departure)}–${s.destination} ${clean(s.arrival)}${s.operatingAirline ? ` · Operated by ${clean(s.operatingAirline)}` : ""}`);
      if (f.returnSegments && !result.query.outboundFlight) {
        lines.push(`   Example return pairing (not selected): ${f.returnSegments.map(s => `${clean(s.flightNumber)} · ${s.origin} ${clean(s.departure)}–${s.destination} ${clean(s.arrival)}`).join(" / ")}`);
      }
      lines.push(`   ${f.fares.map(fareText).join("; ")}`);
    });
    if (flights.length > limit) lines.push(`Showing first ${limit} of ${flights.length}; narrow the search for fewer results.`);
  };
  if (result.cache) lines.push(result.cache.source === "cache" ? `Cached snapshot from ${result.searchedAt}; not refreshed. Retained until ${result.cache.expiresAt}. Ask for a fresh search to refresh.` : "Fetched live for this request.");
  group(result.query.outboundFlight ? `Return choices for ${result.query.outboundFlight} (${result.query.outboundFare})` : result.query.returnDate ? "Initial outbound candidates" : "Outbound", result.outbound);
  if (result.inbound) group("Return", result.inbound);
  for (const warning of result.warnings) lines.push(`Note: ${clean(warning)}`);
  lines.push("", `Searched ${result.searchedAt}. Fares may change until ticketed.`);
  return lines.join("\n");
}
