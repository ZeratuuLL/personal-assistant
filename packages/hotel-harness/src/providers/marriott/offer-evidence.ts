import type { HotelOffer } from '../../types.js';
import type { OfferEvidencePresentation } from '../../provider-definitions.js';

const exact=(value:object,keys:string[])=>Object.keys(value).sort().join(',')===[...keys].sort().join(',');
export function validMarriottOfferEvidence(offer:HotelOffer):boolean {
 const evidence=offer.providerEvidence;
 if(evidence===undefined)return true;
 if(evidence.kind==='room-card-total')return exact(evidence,['kind','quote','totalLabel','taxes','feeLabel','audienceLabel'])&&['rate','from-price'].includes(evidence.quote)&&evidence.totalLabel==='Total Per Room'&&['shown-with-taxes-and-fees','taxes-unverified'].includes(evidence.taxes)&&(evidence.feeLabel===null||typeof evidence.feeLabel==='string'&&/^Includes [\d,]+(?:\.\d{2})? USD [A-Za-z ]{1,40} Fee$/.test(evidence.feeLabel))&&(evidence.quote==='rate'?['Member Rate','Non-Member Rate'].includes(evidence.audienceLabel as string):evidence.audienceLabel===null);
 if(evidence.kind==='room-rate-total')return exact(evidence,['kind','totalLabel','feeStatement','audienceLabel'])&&evidence.totalLabel==='Total Per Room'&&evidence.feeStatement==='Taxes and all fees included'&&['Member Rate','Non-Member Rate'].includes(evidence.audienceLabel);
 return evidence.kind==='reward-room-points'&&exact(evidence,['kind','unitLabel','audienceLabel','roomMatch'])&&evidence.unitLabel==='Points / Stay'&&evidence.audienceLabel==='Member Rate'&&['cash-room','other-room'].includes(evidence.roomMatch);
}
export function presentMarriottOfferEvidence(offer:HotelOffer):OfferEvidencePresentation {
 const evidence=offer.providerEvidence;if(!evidence)return {hotelLocalDeadline:false,lines:[]};
 if(evidence.kind==='room-card-total')return {hotelLocalDeadline:false,lines:[
  evidence.quote==='rate'?`Displayed provider "${evidence.totalLabel}" for the full stay of one room.`:`The room card's own from-price ("Rates from", "${evidence.totalLabel}") for the full stay of one room; the rate plan behind it (possibly prepaid or non-refundable) was not read.`,
  evidence.taxes==='shown-with-taxes-and-fees'?'Shown with the page\'s "Show with taxes and fees" control checked; no tax breakdown was shown.':'The page\'s "Show with taxes and fees" control was not proven checked: taxes and fees may be excluded.',
  ...evidence.feeLabel?[`The card states "${evidence.feeLabel}".`]:[],
  'Cancellation terms were not captured for this rate; refundability and deadline unverified.',
  ...evidence.audienceLabel?[`${evidence.audienceLabel} as displayed; rate audience and eligibility unverified.`]:[],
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
