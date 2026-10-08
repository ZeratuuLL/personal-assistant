// Provenance: the public text rows of one selected room card on Marriott's
// /reservation/rateListMenu.mi for JW Marriott Miami, 2026-11-23 → 2026-11-26, 1 room,
// 2 adults, "Show with taxes and fees" checked, read by the extension room step during a
// live ordinary search on 2026-10-05 (59 rows, omitted 0). Only these public rate rows are
// kept here: no page capture, address, account or other diagnostic data.
export const observedRoomName='Guest room, 2 Double';
export const observedRoomRows:readonly string[]=[
 'Guest room, 2 Double','Room Details','Rates from','268','USD Avg / Night','805 Total Per Room','Taxes and all fees included','Hide Rates',
 'Flexible Rate','Most Popular','Free cancellation before or on Nov 21, 2026','Taxes and all fees included','Member Rate','316','USD Avg / Night','948 Total Per Room','Select',
 'Stay Longer and Save','Free cancellation before or on Nov 21, 2026','Taxes and all fees included','Member Rate','268','USD Avg / Night','805 Total Per Room','Select',
 'Prepay Non Refundable','Prepay in full, non-refundable if cancelled more than 1 day after booking','Taxes and all fees included','Member Rate','284','USD Avg / Night','854 Total Per Room','Select',
 'Prepay Non-refundable with Breakfast','Includes breakfast, changes up to 14 days prior to stay, prepay in full, non-refundable if cancelled more than 1 day after booking','Taxes and all fees included','Non-Member Rate','324','USD Avg / Night','972 Total Per Room','Select',
 'Discover Miami and its Endless Summers','25 USD food and beverage coupon daily, 5000 Bonus Points per stay, valet parking','Free cancellation before or on Nov 21, 2026','Taxes and all fees included','Package Rate','368','USD Avg / Night','1,104 Total Per Room','Select',
 'Stay for Breakfast','Includes breakfast for 2 adults daily','Free cancellation before or on Nov 21, 2026','Taxes and all fees included','Package Rate','435','USD Avg / Night','1,307 Total Per Room','Select'];

// Provenance: the public text rows of the same hotel's room card read by the extension's
// room points step in the site's own points mode (JW Marriott Miami, 2026-11-23 →
// 2026-11-26, 1 room, 2 adults, the cash room "Guest room, 2 Double", omitted 0). Curated
// for the reward parser: the exact preface and reward segment, then three of the card's
// cash segments exactly as observed (one flexible, one prepay, one package); the other
// three cash segments are left out. Only public rate rows; no page capture or account data.
export const observedRewardRoomName='Guest room, 2 Double';
export const observedRewardRoomRows:readonly string[]=[
 'Guest room, 2 Double','Room Details','Rates from','151,000','Points / Stay','Hide Rates',
 'Redemption','Free cancellation before or on Nov 21, 2026','Member Rate','151,000','Points / Stay','Select',
 'Flexible Rate','Free cancellation before or on Nov 21, 2026','Taxes and all fees included','Member Rate','316','USD Avg / Night','948 Total Per Room','Select',
 'Prepay Non Refundable','Prepay in full, non-refundable if cancelled more than 1 day after booking','Taxes and all fees included','Member Rate','284','USD Avg / Night','854 Total Per Room','Select',
 'Discover Miami and its Endless Summers','25 USD food and beverage coupon daily, 5000 Bonus Points per stay, valet parking','Free cancellation before or on Nov 21, 2026','Taxes and all fees included','Package Rate','368','USD Avg / Night','1,104 Total Per Room','Select'];

// Provenance: the public text rows of one selected room card for an Aloft property, the
// first verified hotel of a live ordinary Marriott cash search on 2026-10-05, read by the
// extension room step under its former 60-row cap: these are the 60 retained rows exactly
// as observed, with omitted 26 (the full 86-row card was not retained). Dates and
// occupancy are not kept; every displayed total is three times its nightly figure.
// Note the observed prepay plans that carry a "Free cancellation before …" line.
export const observedAloftRoomName='1 King Bed';
export const observedAloftOmitted=26;
export const observedAloftRoomRows:readonly string[]=[
 '1 King Bed','Room Details','Rates from','183','USD Avg / Night','549 Total Per Room','Taxes and all fees included','Hide Rates',
 'Stay 3 and Save','Most Popular','Free cancellation before 05:59 PM hotel time on Sat, 21 Nov, 2026','Taxes and all fees included','Member Rate','203','USD Avg / Night','610 Total Per Room','Select',
 'Flexible Rate','Free cancellation before 05:59 PM hotel time on Sat, 21 Nov, 2026','Taxes and all fees included','Member Rate','209','USD Avg / Night','627 Total Per Room','Select',
 'Prepay Non-Refundable Non-Changeable','Free cancellation before 05:59 PM hotel time on Tue, 06 Oct, 2026','Taxes and all fees included','Non-Member Rate','183','USD Avg / Night','549 Total Per Room','Select',
 'Member Plan Ahead and Save - Non-Refundable Non-Changeable','Free cancellation before 05:59 PM hotel time on Tue, 06 Oct, 2026','Taxes and all fees included','Member Rate','199','USD Avg / Night','598 Total Per Room','Select',
 'Discover Brickell','Includes $10 Food and Beverage Credit','Free cancellation before 05:59 PM hotel time on Sat, 21 Nov, 2026','Taxes and all fees included','Member Rate','203','USD Avg / Night','611 Total Per Room','Select',
 'Stay for Breakfast','Includes Breakfast','Free cancellation before 05:59 PM hotel time on Sat, 21 Nov, 2026','Taxes and all fees included','Member Rate','208','USD Avg / Night','625 Total Per Room','Select',
 'Stay Tonight Cruise Tomorrow'];
