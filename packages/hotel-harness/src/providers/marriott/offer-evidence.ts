import type { HotelOffer } from '../../types.js';
import type { OfferEvidencePresentation } from '../../provider-definitions.js';

const exact=(value:object,keys:string[],optional:string[]=[])=>Object.keys(value).filter(key=>!optional.includes(key)).sort().join(',')===[...keys].sort().join(',');
/** The listed-rate labels (optional: captures before 2026-10-20 lack them). */
const labels=['rateDescription','inclusions'];
const validLabels=(e:{rateDescription?:unknown;inclusions?:unknown})=>(e.rateDescription===undefined||e.rateDescription===null||typeof e.rateDescription==='string'&&e.rateDescription.length>0&&e.rateDescription.length<=220)&&(e.inclusions===undefined||Array.isArray(e.inclusions)&&e.inclusions.length<=8&&e.inclusions.every(term=>typeof term==='string'&&/^[a-z ]{1,40}$/.test(term)));
const safeLabel=(v:unknown)=>typeof v==='string'&&v.length>0&&v.length<=80&&!/[\x00-\x1f\x7f]/.test(v);
export function validMarriottOfferEvidence(offer:HotelOffer):boolean {
 const evidence=offer.providerEvidence;
 if(evidence===undefined)return true;
 if(evidence.kind==='room-card-total')return exact(evidence,['kind','quote','totalLabel','taxes','feeLabel','audienceLabel'],labels)&&validLabels(evidence)&&['rate','from-price'].includes(evidence.quote)&&evidence.totalLabel==='Total Per Room'&&['shown-with-taxes-and-fees','taxes-unverified'].includes(evidence.taxes)&&(evidence.feeLabel===null||typeof evidence.feeLabel==='string'&&/^Includes [A-Za-z0-9 ,.$&\/-]{1,100}$/.test(evidence.feeLabel))&&(evidence.quote==='rate'?safeLabel(evidence.audienceLabel):evidence.audienceLabel===null);
 if(evidence.kind==='reward-card-points')return exact(evidence,['kind','totalLabel','roomMatch'],labels)&&validLabels(evidence)&&typeof evidence.totalLabel==='string'&&/^(?:points ?\/ ?stay|total points|points total|total per room)$/i.test(evidence.totalLabel)&&['cash-room','other-room'].includes(evidence.roomMatch);
 if(evidence.kind==='room-rate-total')return exact(evidence,['kind','totalLabel','feeStatement','audienceLabel'])&&evidence.totalLabel==='Total Per Room'&&evidence.feeStatement==='Taxes and all fees included'&&['Member Rate','Non-Member Rate'].includes(evidence.audienceLabel);
 return evidence.kind==='reward-room-points'&&exact(evidence,['kind','unitLabel','audienceLabel','roomMatch'])&&evidence.unitLabel==='Points / Stay'&&evidence.audienceLabel==='Member Rate'&&['cash-room','other-room'].includes(evidence.roomMatch);
}
/** A listed rate's own description and stated inclusions, when shown. */
function rateLabelLines(e:{rateDescription?:string|null;inclusions?:string[]}):string[] {
 return [...e.inclusions?.length?[`Includes (as stated by the rate): ${e.inclusions.join(', ')}.`]:[],...e.rateDescription?[`Rate description: ${e.rateDescription}`]:[]];
}
/** A live card rate's cancellation as read from its Rate Details dialog. */
function cardCancellationLine(offer:HotelOffer):string {
 const c=offer.cancellation;
 if(c.refundable===true&&c.deadline)return /T\d\d:\d\d$/.test(c.deadline)?'Free-cancellation cutoff from the rate\'s "Rate Details", in hotel local time as displayed; the UTC offset is not stated.':'Free-cancellation deadline from the rate\'s "Rate Details" is a date only as displayed; time of day and time zone are not stated.';
 // Prepay / non-refundable by the rate's own title or line (room-offers.ts marriottRateCancellation).
 if(c.refundable===false)return `Non-refundable as displayed${c.description?` ("${c.description}")`:''}.`;
 if(c.description)return 'Cancellation terms as displayed in the rate\'s "Rate Details"; refundability and deadline were not recognized.';
 return 'Cancellation terms were not captured for this rate; refundability and deadline unverified.';
}
export function presentMarriottOfferEvidence(offer:HotelOffer):OfferEvidencePresentation {
 const evidence=offer.providerEvidence;if(!evidence)return {hotelLocalDeadline:false,lines:[]};
 if(evidence.kind==='room-card-total')return {hotelLocalDeadline:true,lines:[
  evidence.quote==='rate'?`Displayed provider "${evidence.totalLabel}" for the full stay of one room.`:`The room card's own from-price ("Rates from", "${evidence.totalLabel}") for the full stay of one room; the rate plan behind it (possibly prepaid or non-refundable) was not read.`,
  evidence.taxes==='shown-with-taxes-and-fees'?'Shown with the page\'s "Show with taxes and fees" control checked; no tax breakdown was shown.':'The page\'s "Show with taxes and fees" control was not proven checked: taxes and fees may be excluded.',
  ...evidence.feeLabel?[`The card states "${evidence.feeLabel}".`]:[],
  cardCancellationLine(offer),
  ...evidence.audienceLabel?[`Rate type: ${evidence.audienceLabel} as displayed; rate audience and eligibility unverified.`]:[],
  ...rateLabelLines(evidence),
 ]};
 if(evidence.kind==='reward-card-points')return {hotelLocalDeadline:true,pointsSuffix:` for the stay (as displayed "${evidence.totalLabel}"); additional cash taxes/fees unverified`,lines:[
  `Displayed provider points for the full stay of one room ("${evidence.totalLabel}"), read after switching the room page to the site's own "Use Points/Awards" mode. Any additional cash taxes or fees for this reward stay are unverified; none are taken from the cash rates.`,
  evidence.roomMatch==='cash-room'?'Same room type as the cash room rates.':'A different room type from the cash room rates.',
  cardCancellationLine(offer),
  ...rateLabelLines(evidence),
  'Award eligibility and availability at booking unverified.',
 ]};
 if(evidence.kind==='room-rate-total')return {hotelLocalDeadline:true,lines:[
  `Displayed provider "${evidence.totalLabel}" for the full stay; the provider states "${evidence.feeStatement}". No tax or fee breakdown was shown.`,
  !offer.cancellation.deadline?'Cancellation terms were not captured for this rate; refundability and deadline unverified.':/T\d\d:\d\d$/.test(offer.cancellation.deadline)?'Cancellation cutoff is in hotel local time as displayed; the UTC offset is not stated.':'Cancellation deadline is a date only as displayed; time of day and time zone are not stated.',
  `${evidence.audienceLabel} as displayed; rate audience and eligibility unverified.`,
 ]};
 return {hotelLocalDeadline:true,pointsSuffix:` for the stay (as displayed "${evidence.unitLabel}"); additional cash taxes/fees unverified`,lines:[
  `Displayed provider points for the full stay of one room ("${evidence.unitLabel}"), read in the site's points mode. Any additional cash taxes or fees for this reward stay are unverified; none are taken from the cash rates.`,
  evidence.roomMatch==='cash-room'?'Same room type as the cash room rates.':'A different room type from the cash room rates.',
  offer.cancellation.deadline&&/T\d\d:\d\d$/.test(offer.cancellation.deadline)?'Cancellation cutoff is in hotel local time as displayed; the UTC offset is not stated.':'Cancellation deadline is a date only as displayed; time of day and time zone are not stated.',
  `${evidence.audienceLabel} as displayed; award eligibility and availability at booking unverified.`,
 ]};
}
