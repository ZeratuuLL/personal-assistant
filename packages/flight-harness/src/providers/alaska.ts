import { diagnosticStep } from '../diagnostics.js';
import { parseAlaskaReturns, parseAlaskaResponse } from "./alaska-response.js";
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
  diagnosticStep(`session-${state}`);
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
    if(value.status===403){diagnosticStep('http-forbidden');throw new FlightError('AUTH_INTERACTION_REQUIRED');}
    if(value.status!==200)throw new FlightError('UNEXPECTED_RESPONSE');
    diagnosticStep('response-parse');
    const initial=parseAlaskaResponse(value.text,search);
    return search.outboundFlight ? loadReturnChoices(page,search,initial) : initial;
  });
}

export async function loadReturnChoices(page:Page,search:FlightSearch,initial:SearchResult):Promise<SearchResult> {
  const flightKey=(option:import('../types.js').FlightOption)=>option.segments.map(s=>s.flightNumber.replace(/\s+/g,'')).join(',');
  const matches=initial.outbound.filter(o=>flightKey(o)===search.outboundFlight);
  if(!matches.length)throw new FlightError('NO_RESULTS');
  const selected=matches[0]!;
  if(matches.some(o=>JSON.stringify(o.segments)!==JSON.stringify(selected.segments)))throw new FlightError('INVALID_INPUT');
  if(!selected.fares.some(f=>f.available&&f.product===search.outboundFare))throw new FlightError('NO_RESULTS');
  const main=page.getByRole('main').last();
  const groups=main.getByRole('group',{name:'Select a fare',exact:true});
  await groups.first().waitFor({timeout:30_000});
  let index=-1;
  for(let expansion=0;expansion<100;expansion++) {
    const keys=await groups.evaluateAll(elements=>elements.map(group=>{
      let parent=group.parentElement;
      for(let level=0;parent&&level<6;level++,parent=parent.parentElement){
        if(parent.tagName==='MAIN')break;
        const matches=(parent.textContent??'').match(/\b[A-Z0-9]{2}\s+\d{1,4}\b/g);
        if(matches?.length)return [...new Set(matches.map(x=>x.replace(/\s+/g,'')))].join(',');
      }return '';
    }));
    index=keys.indexOf(search.outboundFlight!);if(index>=0)break;
    const more=main.getByRole('button',{name:'Show more results',exact:true});
    if(!await more.isVisible())break;
    const count=await groups.count();await more.click();await groups.nth(count).waitFor();
  }
  if(index<0)throw new FlightError('SITE_CHANGED');
  const response=page.waitForResponse(r=>{
    const u=new URL(r.url());return u.origin==='https://www.alaskaair.com'&&u.pathname==='/search/api/flightresults'&&r.request().method()==='POST';
  },{timeout:60_000}).then(async r=>({status:r.status(),text:await r.text()})).then(value=>({value}),()=>({value:undefined}));
  const fare=groups.nth(index).getByRole('button',{name:new RegExp('^'+search.outboundFare+'(?: |$)')});
  if(!await fare.isEnabled())throw new FlightError('NO_RESULTS');
  diagnosticStep('return-search');
  await fare.click();
  const {value}=await continueOutboundFare(page,search.outboundFare!,response);
  if(!value)throw new FlightError('SITE_CHANGED');
  if(value.status===429)throw new FlightError('RATE_LIMITED');
  if(value.status===403){diagnosticStep('http-forbidden');throw new FlightError('AUTH_INTERACTION_REQUIRED');}
  if(value.status!==200)throw new FlightError('UNEXPECTED_RESPONSE');
  diagnosticStep('response-parse');
  return parseAlaskaReturns(value.text,search,selected);
}

// Saver has its own acknowledgement; Main/Premium may offer a refundable upsell.
// Only continue with the requested product, and stop before selecting a return.
export async function continueOutboundFare<T>(page:Page,product:string,response:Promise<T>):Promise<T> {
  const button=page.getByRole('button',{name:product==='Saver'?'Continue with Saver':'Continue with flights',exact:true});
  const next=await Promise.race([
    response.then(value=>({kind:'response' as const,value})),
    button.waitFor({timeout:60_000}).then(()=>({kind:'continue' as const})),
  ]);
  if(next.kind==='response')return next.value;
  diagnosticStep(product==='Saver'?'return-continue-saver':'return-continue-flights');
  await button.click();
  return response;
}
