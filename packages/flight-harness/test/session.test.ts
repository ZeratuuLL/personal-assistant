import test from "node:test";
import assert from "node:assert/strict";
import { parseArgs as parseRawArgs } from "../src/args.js";

const parseArgs = (args: string[]) => parseRawArgs([...args, "--source", "alaska"]);
test("manual login replaces password commands", () => {
  assert.deepEqual(parseArgs(["auth","login","--profile","personal"]),{kind:"auth-login",source:"alaska",profile:"personal",confirmed:false});
  assert.throws(()=>parseArgs(["credentials","set","--profile","personal"]));
});
