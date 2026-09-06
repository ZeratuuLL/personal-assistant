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
  outboundFare?: "Saver" | "Main" | "Premium" | "First";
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
  priceBasis?: "per-person" | "average-per-person" | "unknown";
  priceScope?: "one-way" | "round-trip" | "unknown";
  available: boolean;
  cash?: number;
  currency?: string;
  points?: number;
  indicators?: string[];
}
export interface FlightOption {
  segments: FlightSegment[];
  duration: string;
  durationMinutes?: number;
  returnSegments?: FlightSegment[];
  returnDurationMinutes?: number;
  stops: number;
  fares: Fare[];
}
export interface SearchResult {
  query: FlightSearch;
  outbound: FlightOption[];
  inbound?: FlightOption[];
  searchedAt: string;
  warnings: string[];
  coverage?: "complete" | "initial-results" | "return-results";
  cache?: { source: "live" | "cache"; expiresAt: string };
  displayLimit?: number;
}
