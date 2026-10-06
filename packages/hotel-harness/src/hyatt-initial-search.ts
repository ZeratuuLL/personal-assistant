import type {HyattInitialPriceData} from '../../browser-extension/src/hotel/hyatt-initial-price.js';
import {validateOffer,offerEligibility} from './offers.js';
import type {HotelQuery,HotelResult,SearchCriteria,HotelOffer,PaymentCoverage} from './types.js';

export function hyattPublicPaymentCoverage(query:HotelQuery,offers:HotelOffer[]):PaymentCoverage {
 const coverage={} as PaymentCoverage;
 for(const payment of ['cash','points','cash_points'] as const){
  if(!query.payments.includes(payment))coverage[payment]={status:'not-requested'};
  else if(payment==='points'&&query.occupancy.length>1)coverage[payment]={status:'unsupported',detail:'Hyatt award room searches support one room at a time. Run a one-room points search; any displayed points card has an unverified unit and must not be multiplied into a two-room award total or availability.'};
  else if(offers.some(offer=>offer.payment===payment))coverage[payment]={status:'available',detail:query.occupancy.length>1?'Two-room search amount; price unit and final stay total unverified':payment==='points'
   ?'Provider leading nightly points; stay total, additional cash fees and cancellation unverified'
   :'Provider leading nightly cash; final stay total, taxes and mandatory fees unverified'};
  else coverage[payment]={status:'unverified',detail:`No proved public nightly ${payment} offer returned for this hotel set; availability remains unverified`};
 }
 return coverage;
}

// Called only after the closed initial-data wire variant matches the exact request.
export function normalizeHyattInitialPrices(data:HyattInitialPriceData,query:HotelQuery,criteria:SearchCriteria):HotelResult {
 const capturedAt=new Date(data.observedAt).toISOString();
 const hotels=data.properties.map(property=>{
  const offer:HotelOffer={
   id:property.code+':public-leading-'+property.payment, payment:property.payment,rateCode:'public-leading-rate',
   rateName:property.payment==='cash'?'Provider leading average nightly rate':'Provider leading nightly points rate',
   productLabel:property.payment==='cash'?'Public nightly cash':'Public nightly points',
   rooms:[],scope:{unit:property.unit,occupancy:structuredClone(query.occupancy),checkIn:query.checkIn,checkOut:query.checkOut},
   cancellation:{},sourceLink:property.reference,capturedAt,
   ...(property.payment==='cash'?{
   publicPrice:{source:'hyatt',payment:'cash',currencyProof:'verified',unitSource:'initial-props',modifier:'from-average',
    ...(property.nightlyIncludingFeesBeforeTaxes!==undefined?{nightlyIncludingFeesBeforeTaxes:property.nightlyIncludingFeesBeforeTaxes}:{}),
    ...(property.nightlyAfterTax!==undefined?{nightlyAfterTax:property.nightlyAfterTax}:{})},
   cash:{currency:'USD',amount:property.amount,taxesIncluded:'unverified',feesIncluded:'unverified',mandatoryCharges:'unverified',charges:[],feeInformation:[]},
   }:{publicPrice:{source:'hyatt',payment:'points',paymentModeProof:'verified',unitSource:'initial-props',modifier:'from'},
    points:{program:property.program,amount:property.amount}}),
   eligibility:'eligible'
  };
  validateOffer(offer,query);offer.eligibility=offerEligibility(offer,criteria);
  return {code:property.code,name:property.name,address:'',brand:'',currency:'USD',availability:'Provider search reports a leading rate',
   priceBasis:'unverified' as const,offers:[offer],paymentCoverage:hyattPublicPaymentCoverage(query,[offer]),scanned:true,rooms:[],roomsCapturedAt:capturedAt,roomsCached:false,
   roomsCoverage:query.occupancy.length>1?'Two-room card price unit is unverified. Amount cannot be compared to a stay budget. Room type, policy, fees and final total unverified.':property.payment==='cash'?'Room type, cancellation and final stay total unverified. Alternative nightly figures are provider-reported search amounts, not additive fees or a reservation guarantee.'
    :'Room type, cancellation, stay total and additional cash fees unverified. Leading nightly points are not a reservation guarantee.',
   roomLink:property.reference};
 });
 const truncation=[data.parserTruncated?'source projection capped at 50 hotels':null,data.scanTruncated?'requested scan limit reached':null].filter(Boolean);
 return {version:6,accountContext:'identity-unverified',rateAudience:'unverified',query:structuredClone(query),resolvedDestination:query.destination,capturedAt,hotels,cached:false,paymentCoverage:hyattPublicPaymentCoverage(query,hotels.flatMap(hotel=>hotel.offers)),
  coverage:'Captured '+hotels.length+' provider leading nightly '+data.payment+' prices from '+data.scannedCount+' examined hotels ('+data.candidateCount+' candidates). Destination, dates, occupancy, '+data.payment+' mode and each rate\'s '+(data.payment==='cash'?'USD':'World of Hyatt points')+' denomination verified against initial data in the same search document. Identity and rate audience unverified. Rates are '+(data.payment==='cash'?'average nightly-from amounts':'nightly-from points')+', not verified stay totals.'+
   (query.occupancy.length>1?' Two-room card price units are unverified; no stay-budget comparison. Room enrichment does not establish the cheapest or best property.':'')+
   (data.rejections.length?' Excluded: '+data.rejections.map(item=>item.reason+' '+item.count).join('; ')+'.':'')+
   (truncation.length?' Partial coverage: '+truncation.join('; ')+'.':''),
  scan:{candidateHotels:data.candidateCount,scannedHotels:data.scannedCount,pricedHotels:hotels.length,eligibleHotels:hotels.filter(h=>h.offers[0]!.eligibility==='eligible').length,
   scanLimit:criteria.scanLimit??40,truncated:data.parserTruncated||data.scanTruncated,ranking:'native payment alternatives; no price ranking',
   budgetUnverifiedOffers:hotels.filter(h=>h.offers[0]!.eligibility==='budget-unverified').length}}
}
