import { requireSource, type SourceName } from "./sources.js";
import { filterFlags, parseFilters, type SearchOptions } from "./filters.js";
import { FlightError } from "./errors.js";
import { validateProfileName } from "./profile.js";
import { validateSearch } from "./validation.js";
import type { FlightSearch } from "./types.js";
export type Command =
  | { kind: "help" | "sources" }
  | { kind: "profiles"; source: SourceName }
  | { kind: "profile-add" | "profile-delete" | "auth-check" | "auth-login"; source: SourceName; profile: string; confirmed: boolean }
  | { kind: "search"; query: FlightSearch; options?: SearchOptions };
export function parseArgs(argv: string[]): Command {
  const bad = (): never => { throw new FlightError("INVALID_INPUT"); };
  if (!argv.length || (argv.length === 1 && ["--help", "-h"].includes(argv[0]!))) return { kind: "help" };
  const words = [...argv];
  const primary = words.shift();
  const kind = ["profile", "auth"].includes(primary ?? "") ? `${primary}-${words.shift()}` : primary;
  const common = ["source", "provider", "profile"];
  const allowed: Record<string, string[]> = {
    sources: [], profiles: ["source", "provider"], "profile-add": common, "profile-delete": [...common, "confirm"],
    "auth-check": common, "auth-login": common,
    search: [...common, "origin", "destination", "depart", "return", "adults", "children", "points", "refresh", "outbound-flight", "outbound-fare", ...filterFlags],
  };
  if (!kind || !allowed[kind]) bad();
  const options = new Map<string, string>();
  while (words.length) {
    const token = words.shift()!;
    if (!token.startsWith("--")) bad();
    const key = token.slice(2);
    if (!allowed[kind!]!.includes(key) || options.has(key)) bad();
    const value = ["points", "confirm", "refresh"].includes(key) ? "true" : words.shift();
    if (!value || value.startsWith("--")) bad();
    options.set(key, value!);
  }
  const required = (key: string) => options.get(key) || bad();
  if (kind === "sources") return { kind };
  if (options.has("source") && options.has("provider")) bad();
  const source = requireSource(options.get("source") ?? options.get("provider"));
  if (kind === "profiles") return { kind, source };
  const profile = validateProfileName(required("profile"));
  if (kind === "search") {
    const count = (key: string, fallback: string): number => {
      const value = options.get(key) ?? fallback;
      if (!/^\d+$/.test(value)) bad();
      return Number(value);
    };
    const filters = parseFilters(options);
    if (!options.has("return") && (filters.returnDeparture || filters.returnArrival)) bad();
    const local = Object.keys(filters).length || options.has("refresh") ? { options: { filters, refresh: options.has("refresh") } } : {};
    const selection = options.has('outbound-flight') || options.has('outbound-fare') ? {
      outboundFlight: options.get('outbound-flight')?.toUpperCase().replace(/\s+/g,''),
      outboundFare: options.get('outbound-fare') as FlightSearch['outboundFare'],
    } : {};
    return { kind, ...local, query: validateSearch({ provider: source, profile, ...selection,
      origin: required("origin").toUpperCase(), destination: required("destination").toUpperCase(),
      depart: required("depart"), returnDate: options.get("return"), adults: count("adults", "1"), children: count("children", "0"), points: options.has("points"),
    }) };
  }
  if (kind!.endsWith("-delete") && !options.has("confirm")) bad();
  return { kind, source, profile, confirmed: options.has("confirm") } as Command;
}
export const usage = `Flight search harness (Alaska adapter under development)

  flight sources
  flight profiles --source alaska
  flight profile add --source alaska --profile NAME
  flight profile delete --source alaska --profile NAME --confirm
  flight auth check --source alaska --profile NAME
  flight auth login --source alaska --profile NAME          (visible browser, manual sign-in)
  flight search --source alaska --profile NAME --origin SEA --destination LAX --depart YYYY-MM-DD
                [--return YYYY-MM-DD] [--adults 1] [--children 0] [--points]

No default source. All profile, auth, and search commands require --source.
--provider remains an explicit alias for --source; do not pass both.
Maximum 6 passengers; at least one adult. No booking or account changes.
Profile deletion removes its local browser session. The harness stores no passwords.
Local filters (quote comparison operators in your shell):
  --stops "<=1" --cabin ">=Main"  (Saver < Main < First; unknown tiers excluded)
  --outbound-departure HH:MM-HH:MM --outbound-arrival HH:MM-HH:MM
  --return-departure HH:MM-HH:MM --return-arrival HH:MM-HH:MM
  --max-price AMOUNT --currency USD --max-points POINTS
  --max-duration MINUTES --min-layover MINUTES --max-layover MINUTES
  --exclude-connections PDX,LAX --airlines AS --sort price|departure|duration --limit 5
  --refresh  (bypass the one-week local cache; no silent stale fallback)
Times are airport-local and minute-inclusive, including overnight windows.
Prices are per person (mixed passengers: labeled average), with explicit trip scope.
Return choices: --outbound-flight AS725 --outbound-fare Main
For a connection, use comma-separated flight numbers, e.g. AS123,AS456.
Choose both explicitly to retrieve return options for that outbound and fare.
`;
