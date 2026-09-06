import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ProfileStore } from "../src/profile.js";
import { withBrowser } from "../src/browser.js";
import { sessionState, requireSession, SEARCH_URL } from "../src/providers/alaska.js";
import { parseArgs as parseRawArgs } from "../src/args.js";

const parseArgs = (args: string[]) => parseRawArgs([...args, "--source", "alaska"]);
test("manual login replaces password commands", () => {
  assert.deepEqual(parseArgs(["auth","login","--profile","personal"]),{kind:"auth-login",source:"alaska",profile:"personal",confirmed:false});
  assert.throws(()=>parseArgs(["credentials","set","--profile","personal"]));
});

test("browser restart persists session storage, isolates profiles, and checks auth evidence", {skip: process.env.FLIGHT_BROWSER_TEST !== "1"}, async () => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"flight-session-"));
  const store=new ProfileStore(root);
  store.create("alaska","one"); store.create("alaska","two");
  try {
    await withBrowser("alaska", "one",true,async page=>{
      await page.route("**/*", route=>route.fulfill({contentType:"text/html",body:"<html>Test</html>"}));
      await page.goto(SEARCH_URL);
      await page.evaluate(()=>localStorage.setItem("test-session","saved"));
      await page.context().addCookies([{name:"test-session",value:"saved",url:SEARCH_URL,expires:Math.floor(Date.now()/1000)+3600,secure:true,httpOnly:true}]);
    },store);
    await withBrowser("alaska", "one",true,async page=>{
      await page.route("**/*", route=>route.fulfill({contentType:"text/html",body:'<a href="/account">Account overview</a><button>Sign-in or Profile</button><a href="/account/login">Sign in</a>'}));
      await page.goto(SEARCH_URL);
      assert.equal(await page.evaluate(()=>localStorage.getItem("test-session")),"saved");
      assert.equal((await page.context().cookies()).find(c=>c.name==="test-session")?.value,"saved");
      assert.equal(await sessionState(page),"signed-out");
      await assert.rejects(requireSession(page),{code:"AUTH_INTERACTION_REQUIRED"});
      await page.setContent('<a href="/account">Account overview</a><button>Sign-in or Profile</button>');
      assert.equal(await sessionState(page),"unknown");
      await page.setContent('<button>Sign out</button>');
      assert.equal(await sessionState(page),"authenticated");
      await page.setContent('<img alt="CAPTCHA image challenge">');
      assert.equal(await sessionState(page),"challenge");
    },store);
    await withBrowser("alaska", "two",true,async page=>{
      await page.route("**/*",route=>route.fulfill({body:"Test"}));await page.goto(SEARCH_URL);
      assert.equal(await page.evaluate(()=>localStorage.getItem("test-session")),null);
      assert.equal((await page.context().cookies()).some(c=>c.name==="test-session"),false);
    },store);
  }finally {fs.rmSync(root,{recursive:true,force:true});}
});
