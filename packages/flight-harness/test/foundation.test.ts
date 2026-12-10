import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs as parseRawArgs } from "../src/args.js";
import { ProfileStore, validateProfileName } from "../src/profile.js";
import { validateSearch } from "../src/validation.js";
import { FlightError, renderError, exitCodes } from "../src/errors.js";
import { renderResults } from "../src/render.js";
import type { FlightSearch } from "../src/types.js";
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
test("profiles are isolated, require explicit creation, reject symlinks, and lock concurrently", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"flight-test-"));
  const store = new ProfileStore(root);
  try {
    assert.throws(()=>store.require("alaska","absent"), {code:"PROFILE_NOT_FOUND"});
    store.create("alaska","personal"); store.create("alaska","family"); store.create("alaska","lifeng.wei");
    assert.deepEqual(store.list("alaska"),["family","lifeng.wei","personal"]);
    assert.equal(store.require("alaska","lifeng.wei"),path.join(root,"alaska","lifeng.wei"));
    assert.equal(fs.statSync(store.directory("alaska","personal")).mode & 0o777,0o700);
    fs.symlinkSync(store.directory("alaska","family"),path.join(root,"alaska","alias"));
    invalid(()=>store.require("alaska","alias"));
    await store.withLock("alaska","personal",async()=> {
      await assert.rejects(store.withLock("alaska","personal",async()=>{}),{code:"PROFILE_BUSY"});
      await store.withLock("alaska","family",async()=>{});
      await assert.rejects(store.remove("alaska","personal",true),{code:"PROFILE_BUSY"});
    });
    await assert.rejects(store.withLock("alaska","personal",async()=>{throw Error("failure");}));
    await store.withLock("alaska","personal",async()=>{});
    await assert.rejects(store.remove("alaska","personal",false),{code:"INVALID_INPUT"});
    await store.remove("alaska","personal",true);
    assert.deepEqual(store.list("alaska"),["family","lifeng.wei"]);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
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
  for(const args of [['search','--help'],['auth','login','--help'],['profile','delete','-h']])
    assert.deepEqual(parseRawArgs(args),{kind:'help'});
});
