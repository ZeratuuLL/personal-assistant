import test from "node:test";
import assert from "node:assert/strict";
import { parseArgs as parseRawArgs } from "../src/args.js";

const parseArgs = (args: string[]) => parseRawArgs([...args, "--source", "alaska"]);
test("manual login replaces password commands", () => {
  assert.deepEqual(parseArgs(["auth","login","--profile","personal"]),{kind:"auth-login",source:"alaska",profile:"personal",confirmed:false});
  assert.throws(()=>parseArgs(["credentials","set","--profile","personal"]));
});
test('manual browser login is an explicit flag limited to auth login',()=>{
  assert.equal('interactive' in parseRawArgs(['auth','login','--source','delta','--profile','fixture']),false);
  const c=parseRawArgs(['auth','login','--source','delta','--profile','fixture','--interactive']);
  assert.equal(c.kind==='auth-login' && c.interactive,true);
  assert.throws(()=>parseRawArgs(['auth','check','--source','delta','--profile','fixture','--interactive']),{code:'INVALID_INPUT'});
});
