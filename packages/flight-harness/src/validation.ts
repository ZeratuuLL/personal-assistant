import {validOutboundFare} from './source-products.js';
import { requireSource } from "./sources.js";
import { FlightError } from "./errors.js";
import { validateProfileName } from "./profile.js";
import type { FlightSearch } from "./types.js";
export function validateSearch(query: FlightSearch, now = new Date()): FlightSearch {
  const fail = () => { throw new FlightError("INVALID_INPUT"); };
  requireSource(query.provider);
  // No profile: none was named (cli.ts applies the saved default), or a signed-out search.
  if (query.profile !== "") validateProfileName(query.profile);
  if (query.outboundFlight !== undefined || query.outboundFare !== undefined) {
    if (!query.returnDate || !query.outboundFlight || !/^[A-Z0-9]{2}\d{1,4}(?:,[A-Z0-9]{2}\d{1,4})*$/.test(query.outboundFlight) || !validOutboundFare(query.provider,query.outboundFare)) fail();
  }
  if (!/^[A-Z]{3}$/.test(query.origin) || !/^[A-Z]{3}$/.test(query.destination) || query.origin === query.destination) fail();
  const today = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}-${String(now.getDate()).padStart(2,"0")}`;
  for (const date of [query.depart, query.returnDate].filter((s): s is string => s !== undefined)) {
    const parsed = new Date(`${date}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10) !== date || date < today) fail();
  }
  if (query.returnDate && query.returnDate < query.depart) fail();
  if (!Number.isInteger(query.adults) || !Number.isInteger(query.children) || query.adults < 1 || query.children < 0 || query.adults + query.children > 6 || typeof query.points !== "boolean") fail();
  return query;
}
export function displayDate(iso: string): string {
  return `${iso.slice(5,7)}/${iso.slice(8,10)}/${iso.slice(0,4)}`;
}
