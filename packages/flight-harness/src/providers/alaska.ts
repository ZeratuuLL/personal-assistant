import { diagnosticStep } from '../diagnostics.js';
import { parseAlaskaResponse } from "./alaska-response.js";
import { displayDate } from "../validation.js";
import type { Page } from "playwright-core";
import { withBrowser, navigate } from "../browser.js";
import { FlightError } from "../errors.js";
import type { FlightSearch, SearchResult } from "../types.js";

export const SEARCH_URL = "https://www.alaskaair.com/search/";
const LOGIN_URL = "https://www.alaskaair.com/account/login";
export type SessionState = "authenticated" | "signed-out" | "challenge" | "unknown";

// Read only semantic evidence, never account text, input values, or storage.
export async function sessionState(page: Page): Promise<SessionState> {
  const visible = async (locator: ReturnType<Page["locator"]>) => locator.filter({ visible: true }).first().isVisible();
  if (await visible(page.getByRole("img", { name: /captcha/i })) ||
      await visible(page.getByText(/confirm you.re human|verify your identity|enter (?:the )?(?:verification|security) code/i))) return "challenge";
  if (new URL(page.url()).hostname !== "www.alaskaair.com") return "unknown";
  const signIn = page.getByRole("link", { name: /^sign in$/i }).or(page.getByRole("button", { name: /^sign in$/i }));
  const signOut = page.getByRole("link", { name: /^sign out$|^log out$/i }).or(page.getByRole("button", { name: /^sign out$|^log out$/i }));
  if (await visible(signOut) && !(await visible(signIn))) return "authenticated";
  if (await visible(signIn) || await visible(page.locator('input[type="password"]'))) return "signed-out";
  return "unknown";
}
export async function inspectSession(page: Page): Promise<SessionState> {
  const direct = await sessionState(page);
  if (direct !== "unknown") return direct;
  const menu = page.getByRole("button", { name: "Sign-in or Profile", exact: true });
  if (await menu.isVisible()) {
    await menu.click();
    try {
      await page.getByRole("link", { name: /^sign in$|^sign out$|^log out$/i })
        .or(page.getByRole("button", { name: /^sign in$|^sign out$|^log out$/i })).first().waitFor({ timeout: 10_000 });
    } catch { /* Unknown page shape is handled explicitly below. */ }
    return sessionState(page);
  }
  return "unknown";
}
export async function requireSession(page: Page): Promise<void> {
  diagnosticStep("session-check");
  await navigate(page, SEARCH_URL);
  await page.getByRole("button", { name: "Sign-in or Profile", exact: true }).waitFor({ timeout: 20_000 }).catch(() => undefined);
  const state = await inspectSession(page);
  if (state === "authenticated") return;
  if (state === "signed-out" || state === "challenge") throw new FlightError("AUTH_INTERACTION_REQUIRED");
  throw new FlightError("SITE_CHANGED");
}
export async function checkAlaskaAuthentication(profile: string): Promise<void> {
  await withBrowser("alaska", profile, true, requireSession);
}

// The user completes sign-in in a visible, dedicated browser. No credential reads,
// field filling, CAPTCHA solving, or account mutations are performed by the harness.
export async function loginAlaska(profile: string, ready: () => Promise<void>): Promise<void> {
  await withBrowser("alaska", profile, false, async page => {
    // A challenge response is expected during manual login; let the user handle it.
    await page.goto(LOGIN_URL, { waitUntil: "domcontentloaded", timeout: 45_000 })
      .catch(() => { throw new FlightError("NETWORK_ERROR"); });
    await ready();
    // Verify independently after the user signals completion. Never claim success
    // merely because they pressed Enter or closed the window.
    await requireSession(page);
  });
}
export async function searchAlaska(search: FlightSearch): Promise<SearchResult> {
  return withBrowser("alaska", search.profile, true, async page => {
    await requireSession(page);
    await page.getByRole('radio', { name: search.returnDate ? 'Round trip' : 'One way', exact: true }).check();
    for (const [label, code] of [['From', search.origin], ['To', search.destination]] as const) {
      await page.getByRole('combobox', { name: label, exact: true }).fill(code);
      await page.getByRole('option').filter({hasText: new RegExp('\\(' + code + '-')}).first().click();
    }
    const dates = page.getByPlaceholder('MM/DD/YYYY');
    for (const [i, iso] of [search.depart, search.returnDate].entries()) {
      if (!iso) continue;
      await dates.nth(i).fill(displayDate(iso), {force:true});
      await dates.nth(i).press('Tab');
      if (await dates.nth(i).inputValue() !== displayDate(iso)) throw new FlightError('SITE_CHANGED');
    }
    await page.getByRole('button', {name:/^Passengers/}).click();
    for (const [name, target] of [[/^Adults$/,search.adults],[/^Children/,search.children],[/^Lap infants/,0]] as const) {
      const control=page.getByRole('spinbutton', {name});
      for(let step=0;step<7;step++) {
        const value=await control.getAttribute('aria-valuenow');
        const count=value===null?Number((await control.innerText()).match(/\d+/)?.[0]):Number(value);
        if(!Number.isInteger(count))throw new FlightError('SITE_CHANGED');
        if(count===target)break;
        if(step===6)throw new FlightError('SITE_CHANGED');
        await control.getByRole('button',{name:count<target?'+':'−',exact:true}).click();
      }
    }
    await page.getByRole('button', {name:/^Passengers/}).click();
    await page.getByRole('checkbox', {name:'Use points',exact:true}).setChecked(search.points);
    await page.getByRole('checkbox', {name:'Flexible dates',exact:true}).uncheck();
    const pending=page.waitForResponse(r=>{
      const u=new URL(r.url());return u.origin==='https://www.alaskaair.com'&&u.pathname==='/search/results/__data.json';
    },{timeout:60_000}).then(async response=>({status:response.status(),text:await response.text()}));
    const settled=pending.then(value=>({value}),()=>({value:undefined}));
    diagnosticStep('search-submit');
    await page.getByRole('button',{name:'Search flights',exact:true}).click();
    const {value}=await settled;
    if(!value)throw new FlightError('SITE_CHANGED');
    if(value.status===429)throw new FlightError('RATE_LIMITED');
    if(value.status===403)throw new FlightError('AUTH_INTERACTION_REQUIRED');
    if(value.status!==200)throw new FlightError('UNEXPECTED_RESPONSE');
    diagnosticStep('response-parse');
    return parseAlaskaResponse(value.text,search);
  });
}
