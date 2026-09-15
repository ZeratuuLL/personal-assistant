// Bounded public navigation; never logs in or selects a fare.
const BASE = `http://127.0.0.1:${FIXTURE_PORT}`;
const clean = value => String(value ?? 'none').replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 120);
const report = value => fetch(BASE + '/report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
const targets = {
  delta: 'https://www.delta.com/flightsearch/book-a-flight?tripType=ONE_WAY&originCity=SEA&destinationCity=LAX&departureDate=12%2F07%2F2026&paxCount=1',
  united: 'https://www.united.com/en/us/fsr/choose-flights?f=SEA&t=LAX&d=2026-12-07&tt=1&sc=7&st=bestmatches&cbm=-1&cbm2=-1&ft=0&cp=0&ct=0&px=1,0,0,0,0,0,0,0&taxng=1&clm=7&tqp=R',
};
const read = `(() => {
 const text = (document.body?.innerText ?? '').slice(0,200000);
 const rows = [...document.querySelectorAll('[id^="flight-results-grid-"], [class*="FlightBaseCard-styles__flightBaseCardContainer--"]')];
 const rowText = rows.map(row => row.innerText).join(' ').slice(0,100000);
 return JSON.stringify({ready:document.readyState, contentChars:text.length,
   challenge:/access denied|unusual traffic|verify (you are|you're) a? ?human|are you a (robot|human)|pardon the interruption|automated (access|requests)/i.test(text),
   errorMessage:/something went wrong|technical difficult|unable to process|temporarily unavailable|page.{0,20}not found|sorry.{0,40}unable/i.test(text),
   searchControls:!!document.querySelector('input[id*="origin" i],input[id*="fromTrip" i],[aria-label*="From" i],[data-testid*="origin" i]'),
   loginForm:!!document.querySelector('input[type="password"]'),
   gridCount:Math.min(rows.length,500), pricedRowMarkers:Math.min((rowText.match(/\\$\\s?\\d+/g)??[]).length,500),
   flightCodes:Math.min((text.match(/\\b(?:UA|DL)\\s?\\d{1,4}\\b/g)??[]).length,500),
   captchaElementPresent:!!document.querySelector('iframe[src*="captcha" i],#px-captcha'),
   uaFirefox:/firefox/i.test(navigator.userAgent), webdriver:navigator.webdriver===true,
   formCount:Math.min(document.forms.length,30), path:location.pathname.slice(0,120)
 });
})()`;
async function probe(source, cookieStoreId) {
  const started = Date.now();
  let tab;
  const network = { mainStatus: 'none', mainFailed: 'none', scriptFailures: 0, apiErrors: 0 };
  const completed = details => {
    if (details.tabId !== tab?.id) return;
    if (details.type === 'main_frame') network.mainStatus = details.statusCode;
    if (details.type === 'xmlhttprequest' && details.statusCode >= 400) network.apiErrors++;
  };
  const failed = details => {
    if (details.tabId !== tab?.id) return;
    if (details.type === 'main_frame') network.mainFailed = clean(details.error);
    if (details.type === 'script') network.scriptFailures++;
  };
  const filter = {urls:['https://*.delta.com/*','https://*.united.com/*']};
  browser.webRequest.onCompleted.addListener(completed, filter);
  browser.webRequest.onErrorOccurred.addListener(failed, filter);
  let page = null;
  try {
    tab = await browser.tabs.create({ url:'about:blank', cookieStoreId, active:false });
    await browser.tabs.update(tab.id, {url:targets[source]});
    while (Date.now() - started < 45000) {
      try {
        const [result] = await browser.tabs.executeScript(tab.id, {code:read});
        page = JSON.parse(result);
      } catch {}
      if (page?.challenge || network.mainFailed !== 'none' || page?.gridCount > 0 && page?.pricedRowMarkers > 0) break;
      await new Promise(resolve => setTimeout(resolve,500));
    }
    const outcome = page?.challenge ? 'challenge' : network.mainFailed !== 'none' ? 'transport-failed'
      : Number(network.mainStatus) >= 400 ? 'http-error' : page?.gridCount > 0 && page?.pricedRowMarkers > 0 ? 'priced-flight-list-markers'
      : page?.errorMessage ? 'site-error-message' : page?.searchControls ? 'search-form-without-confirmed-flights'
      : page ? 'page-without-confirmed-flights' : 'no-readable-page';
    await report({op:'airline',source,outcome,seconds:((Date.now()-started)/1000).toFixed(2),...network,...page,
      scope:'public_noncredential_probe_only'});
  } catch(error) {
    await report({op:'airline',source,outcome:'probe-error',error:clean(error.message),...network});
  } finally {
    browser.webRequest.onCompleted.removeListener(completed);
    browser.webRequest.onErrorOccurred.removeListener(failed);
    if (tab) await browser.tabs.remove(tab.id).catch(()=>{});
  }
}
(async()=>{
 try {
   const container=await browser.contextualIdentities.create({name:'publicProbe',color:'purple',icon:'circle'});
   for (const source of ['delta','united']) await probe(source,container.cookieStoreId);
   await report({op:'sentinel',phase:'airline-done'});
 } catch(error) { await report({op:'fatal',phase:'airline',error:clean(error.message)}); }
})();
