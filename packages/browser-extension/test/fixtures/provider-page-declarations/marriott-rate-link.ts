// @ts-nocheck
// Page and payload fixtures kept from the retired marriott-rate-link.test.ts (read by fixtureDeclarations; not a test).
const query={destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2};
const cashHref=buildMarriottDirectResultsUrl(query)!;
const rateHref='https://www.marriott.com/search/availabilityCalendar.mi?propertyCode=MIAJW&fromDate=11%2F23%2F2026&isRateCalendar=true';
const card=(name:string,links=`<a href="${rateHref.replace('MIAJW',name.replace(/\W/g,''))}">237 USD / Night</a><a href="${rateHref.replace('MIAJW',name.replace(/\W/g,''))}">View Rates</a>`,extra='')=>`<article ${extra}><div><button>${name}</button></div><div>${links}</div></article>`;
