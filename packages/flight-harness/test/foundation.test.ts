import test from "node:test";
import assert from "node:assert/strict";
import { parseArgs as parseRawArgs } from "../src/args.js";
import { validateProfileName } from "../src/profile.js";
import { validateSearch } from "../src/validation.js";
import { FlightError, renderError, exitCodes } from "../src/errors.js";
import { renderResults } from "../src/render.js";
import { applyFilters } from "../src/filters.js";
import type { FlightSearch, SearchResult } from "../src/types.js";
const query: FlightSearch = { provider: "alaska", profile: "personal", origin: "SEA", destination: "LAX", depart: "2099-10-15", adults: 1, children: 0, points: false };
const invalid = (fn: () => unknown) => assert.throws(fn, (e: unknown) => e instanceof FlightError && e.code === "INVALID_INPUT");
const parseArgs = (args: string[]) => parseRawArgs([...args, "--source", "alaska"]);
test("profile aliases reject traversal and shell syntax", () => {
  for (const name of ["../x", "..", "/tmp/x", "a/b", "a\\b", "$(id)", "UPPER", "a".repeat(33), ""]) invalid(() => validateProfileName(name));
  for (const name of ["personal", "family_2", "-", "_"]) assert.equal(validateProfileName(name), name);
});
test("profile aliases join segments with single dots only, within the same 32 characters", () => {
  for (const name of ["lifeng.wei", "a.b-c_d.9", "a".repeat(15) + "." + "b".repeat(16)]) assert.equal(validateProfileName(name), name);
  for (const name of [".", ".x", "x.", "a..b", "a./b", "lifeng.wei\n", "lifeng\n.wei", "a.b\u0000", "a".repeat(16) + "." + "b".repeat(16)]) invalid(() => validateProfileName(name));
});
test("CLI rejects unknown, duplicate, missing and irrelevant options", () => {
  for (const args of [["wat"], ["profiles", "--points"], ["profile", "add", "--profile"], ["profiles", "--provider", "alaska", "--provider", "alaska"], ["profile", "delete", "--profile", "personal"], ["profiles", "--provider", "delta"]]) invalid(() => parseArgs(args));
});
test("CLI maps complete queries and rejects permissive numeric conversions", () => {
  const args = ["search", "--profile", "personal", "--origin", "sea", "--destination", "lax", "--depart", "2099-10-15"];
  assert.deepEqual(parseArgs(args), {kind:"search",query:{...query,returnDate:undefined}});
  assert.deepEqual(parseArgs([...args,"--return","2099-10-20","--points","--adults","2","--children","1"]), {kind:"search",query:{...query,returnDate:"2099-10-20",points:true,adults:2,children:1}});
  for(const count of ["NaN","1.5","-1","1e0","0x1"]) invalid(()=>parseArgs([...args,"--adults",count]));
});
test("validation rejects invalid calendar dates and passenger combinations", () => {
  for (const change of [{depart:"2099-02-29"},{depart:"2099-02-31"},{depart:"2020-01-01"},{depart:"99-01-01"},{returnDate:"2099-10-14"},{adults:0},{children:-1},{adults:6,children:1},{origin:"SEA\n"},{destination:"SEA"}]) invalid(() => validateSearch({...query,...change}));
  assert.equal(validateSearch({...query,depart:"2096-02-29"}).depart,"2096-02-29");
});
test("error rendering never echoes unknown exception content", () => {
  const output=renderError(new Error("password=hunter2 token=secret https://example.com?cookie=private"));
  assert.equal(output.exitCode,exitCodes.UNEXPECTED_RESPONSE);
  assert.doesNotMatch(output.text,/hunter2|token=|cookie=/);
  for(const code of Object.keys(exitCodes) as (keyof typeof exitCodes)[]) assert.equal(renderError(new FlightError(code)).exitCode,exitCodes[code]);
});
test("renderer distinguishes points, cash, unavailable and missing prices", () => {
  const text=renderResults({query,searchedAt:"2099-01-01T00:00:00Z",warnings:[],outbound:[{segments:[{marketingAirline:"Alaska",flightNumber:"AS 123",origin:"SEA",destination:"LAX",departure:"8:00 AM",arrival:"10:45 AM"}],duration:"2h 45m",stops:0,fares:[{product:"Main",available:true,points:7500,cash:5.6,currency:"USD"},{product:"First",available:false},{product:"Premium",available:true}]}]});
  assert.match(text,/7,500 points \+ \$5\.60/); assert.match(text,/First: unavailable/);assert.match(text,/Premium: price not displayed/);
});

test('recognized subcommands support help without requiring a source or profile',()=>{
  for(const args of [['search','--help'],['auth','associate','--help'],['profile','delete','-h']])
    assert.deepEqual(parseRawArgs(args),{kind:'help'});
});

test('an Alaska round trip renders every line, and a filter that removes everything says so',()=>{
 const depart='2099-03-10',back='2099-03-14';
 const alaska:SearchResult={query:{provider:'alaska',profile:'home',origin:'SEA',destination:'SFO',depart,returnDate:back,adults:1,children:0,points:false},
  searchedAt:'2099-01-01T00:00:00Z',warnings:[],outbound:[{
   segments:[{marketingAirline:'Alaska',flightNumber:'AS 123',origin:'SEA',destination:'SFO',departure:'8:00 AM',arrival:'10:10 AM'}],
   returnSegments:[{marketingAirline:'Alaska',flightNumber:'AS 456',origin:'SFO',destination:'SEA',departure:'5:00 PM',arrival:'7:10 PM'}],
   duration:'2h 10m',stops:0,
   fares:[{product:'Main',available:true,cash:99,currency:'USD',priceKind:'starting-from',priceBasis:'per-person',priceScope:'round-trip'},{product:'First',available:false}],
  }]};
 assert.deepEqual(renderResults(alaska).split('\n'),[
  'Alaska Airlines — SEA to SFO',
  `${depart}–${back} · 1 adult(s), 0 child(ren) · Cash · Profile: home`,
  '',
  'Initial outbound candidates (1 options)',
  '1. AS 123 · Nonstop · 2h 10m',
  '   SEA 8:00 AM–SFO 10:10 AM',
  '   Example return pairing (not selected): AS 456 · SFO 5:00 PM–SEA 7:10 PM',
  '   Main: from $99.00 · per person · round-trip; First: unavailable',
  '',
  'Searched 2099-01-01T00:00:00Z. Fares may change until ticketed.',
 ]);
 assert.equal(applyFilters(alaska,{maxCash:1}).warnings.at(-1),'No captured options match these local filters. This does not mean the airline has no flights.');
});
