import { requireSource, type SourceName } from "./sources.js";
import { isAccountSource, type AccountSource } from "./provider-routes.js";
import { filterFlags, parseFilters, type SearchOptions } from "./filters.js";
import { FlightError } from "./errors.js";
import { validateProfileName } from "./profile.js";
import { validateSearch } from "./validation.js";
import type { FlightSearch } from "./types.js";
export type Command =
  | { kind: "help" | "sources" }
  | { kind: "profiles"; source: SourceName }
  | { kind: "profile-migrate"; source: AccountSource; profile: string; from: string }
  | { kind: "profile-add" | "profile-delete" | "auth-enroll" | "auth-check"; source: SourceName; profile: string; confirmed: boolean }
  | { kind: "auth-setup" | "auth-migrate" | "auth-login" | "browser-start" | "browser-status" | "browser-inspect" | "browser-login" | "browser-open"; source: AccountSource; profile: string; confirmed: boolean; interactive?: boolean }
  | { kind: "search"; query: FlightSearch; options?: SearchOptions };
/** Commands that act on an airline's browser session, password or legacy browser profile. Expedia has none of them. */
const accountSourceCommands = ["profile-migrate", "auth-setup", "auth-migrate", "auth-login"];
/** Words that take a second word: `profile add` is the command `profile-add` in `commandOptions`. */
export const commandGroups = ["profile", "auth", "browser"];
const common = ["source", "provider", "profile"];
/** Per command, the option names (without `--`) it accepts. */
export const commandOptions: Record<string, string[]> = {
  sources: [], profiles: ["source", "provider"], "profile-add": common, "profile-delete": [...common, "confirm"],
  "auth-setup": common, "auth-enroll": common, "auth-migrate": common, "auth-check": common, "auth-login": [...common, "interactive"], "profile-migrate": [...common, "from"],
  "browser-start": common, "browser-status": common, "browser-inspect": common, "browser-login": common, "browser-open": common,
  search: [...common, "origin", "destination", "depart", "return", "adults", "children", "points", "refresh", "outbound-flight", "outbound-fare", ...filterFlags],
};
/** Options that take no value; every other option takes one. */
export const flagOptions = ["points", "confirm", "refresh", "interactive"];
export function parseArgs(argv: string[]): Command {
  const bad = (): never => { throw new FlightError("INVALID_INPUT"); };
  if (!argv.length || (argv.length === 1 && ["--help", "-h"].includes(argv[0]!))) return { kind: "help" };
  const words = [...argv];
  const primary = words.shift();
  const kind = commandGroups.includes(primary ?? "") ? `${primary}-${words.shift()}` : primary;
  if (!kind || !commandOptions[kind]) bad();
  if (words.some(word => word === "--help" || word === "-h")) return {kind:"help"};
  const options = new Map<string, string>();
  while (words.length) {
    const token = words.shift()!;
    if (!token.startsWith("--")) bad();
    const key = token.slice(2);
    if (!commandOptions[kind!]!.includes(key) || options.has(key)) bad();
    const value = flagOptions.includes(key) ? "true" : words.shift();
    if (!value || value.startsWith("--")) bad();
    options.set(key, value!);
  }
  const required = (key: string) => options.get(key) || bad();
  if (kind === "sources") return { kind };
  if (options.has("source") && options.has("provider")) bad();
  const source = requireSource(options.get("source") ?? options.get("provider"));
  if (kind === "profiles") return { kind, source };
  if (kind?.startsWith("browser-") && source !== "united") bad();
  if (accountSourceCommands.includes(kind!) && !isAccountSource(source)) bad();
  const profile = validateProfileName(required("profile"));
  if (kind === "profile-migrate" && isAccountSource(source)) return {kind, source, profile, from: required("from")};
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
  return { kind, source, profile, confirmed: options.has("confirm"), ...(options.has("interactive") ? {interactive:true} : {}) } as Command;
}
export const usage = `Flight search harness (run sources for current capabilities)

  flight sources
  flight browser start --source united --profile NAME     (local selected-tab connection)
  flight browser status|inspect|login|open --source united --profile NAME
  flight profiles --source alaska
  flight profile migrate --source alaska --profile NAME --from /absolute/legacy/browser-profiles
  flight profile add --source alaska --profile NAME
  flight profile delete --source alaska --profile NAME --confirm
  flight auth setup --source SOURCE --profile NAME          (secure credentials and verified account session)
  flight auth enroll --source alaska --profile NAME         (native Keychain setup)
  flight auth migrate --source alaska --profile NAME      (move a legacy record into the shared credential service)
  flight auth check --source alaska --profile NAME
  flight auth login --source alaska --profile NAME          (background session reuse, then Keychain recovery)
  flight auth login --source alaska --profile NAME --interactive (explicit manual browser login)
  flight search --source alaska --profile NAME --origin SEA --destination LAX --depart YYYY-MM-DD
                [--return YYYY-MM-DD] [--adults 1] [--children 0] [--points]
  flight profile add --source expedia --profile NAME        (device owner: register an Expedia alias)
  flight auth enroll --source expedia --profile NAME        (device owner: contact email in a private dialog; Expedia is not contacted)
  flight auth check --source expedia --profile NAME         (read-only: verifies saved Expedia access; never requests a code)

No default source. All profile, auth, and search commands require --source.
Auth setup supports alaska, delta and united; Delta/United require the device extension.
Expedia is a direct API: it has no auth setup, login or migrate, no profile migrate and no browser commands.
--provider remains an explicit alias for --source; do not pass both.
Maximum 6 passengers; at least one adult. No booking or account changes.
Profile deletion removes its local browser session. Credentials are enrolled only through the native macOS Keychain Accessor.
Local filters (quote comparison operators in your shell):
  --stops "<=1" --cabin ">=Main"  (Saver < Main < First; unknown tiers excluded)
  --outbound-departure HH:MM-HH:MM --outbound-arrival HH:MM-HH:MM
  --return-departure HH:MM-HH:MM --return-arrival HH:MM-HH:MM
  --max-price AMOUNT --currency USD --max-points POINTS
  --max-duration MINUTES --min-layover MINUTES --max-layover MINUTES
  --exclude-connections PDX,LAX --airlines AS --sort price|departure|duration --limit 5
  --refresh  (bypass the one-week local cache; no silent stale fallback)
--airlines filters operating-carrier codes; currently supported only by Alaska.
Delta/United cannot verify that restriction and return an explicit error.
Times are airport-local and minute-inclusive, including overnight windows.
Prices are per person (mixed passengers: labeled average), with explicit trip scope.
Alaska return choices: --outbound-flight AS725 --outbound-fare Main
United (experimental; one adult, cash one-way or round trip): --outbound-flight UA677 --outbound-fare "Economy Standard"
United fares: Economy Basic/Standard/Flexible, Economy Plus Standard/Flexible, First Standard/Flexible. Use the full exact name.
Delta (experimental; one adult, cash one-way or round trip): --outbound-flight DL3991 --outbound-fare "Main Classic"
Delta fares: Main/Comfort/First with Basic/Classic/Extra. Use the full exact name; changing return experience may change the outbound experience.
Expedia (cash, adults only; one way or complete round-trip itineraries): --cabin "=Main" or "=First" only; no --points, --children, --airlines or chosen outbound.
Expedia keeps no local cache: every search asks Expedia, and --refresh changes nothing.
For a connection, use comma-separated flight numbers, e.g. AS123,AS456.
Omit --return for one-way; use two one-way searches when the return airport differs.
Choose both selection flags explicitly to retrieve round-trip return options for that outbound and fare.
`;
