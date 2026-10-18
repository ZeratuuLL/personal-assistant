// @ts-nocheck
// Page and payload fixtures kept from the retired marriott-room-rates.test.ts (read by fixtureDeclarations; not a test).
const href='https://www.marriott.com/reservation/rateListMenu.mi?propertyCode=MIAJW';
const query={checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2};
const hotel='JW Marriott Miami';
const card=(room:string,extra='',button='<button type="button" data-testid="rate-button">View Rates</button>')=>`<li><div class="room-card"><h3>${room}</h3><div class="actions">${button}</div><p>${room} text</p>${extra}</div></li>`;
const header=(o:{taxId?:string;points?:boolean;taxes?:boolean}={})=>`<h1>${hotel}</h1>
 <button type="button">Stay Dates <span>(3 NIGHTS)Mon, Nov 23Thu, Nov 26</span></button><button type="button" id="guests">1 Room, 2 Guests</button>
 <input type="checkbox" role="checkbox" name="useRewardsPoints" id="50be2980"${o.points?' checked':''}>
 <input type="checkbox" id="${o.taxId??'Showwithtaxesandfees'}" data-testid="showFullPrice"${o.taxes===false?'':' checked'}><label for="${o.taxId??'Showwithtaxesandfees'}">Show with taxes and fees</label>`;
const rooms=(first=card('Deluxe King'),second=card('Two Queens','<p>USD 999 total</p>'))=>`<h2>Select a Room and Rate</h2><ul>${first}${second}</ul>`;
