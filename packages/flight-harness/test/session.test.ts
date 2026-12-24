import test from "node:test";
import assert from "node:assert/strict";
import { parseArgs as parseRawArgs } from "../src/args.js";

const parseArgs = (args: string[]) => parseRawArgs([...args, "--source", "alaska"]);
test("no command signs in or sets a password", () => {
  for(const words of [["auth","login"],["auth","setup"],["credentials","set"]])assert.throws(()=>parseArgs([...words,"--profile","personal"]),{code:"INVALID_INPUT"},words.join(" "));
});
