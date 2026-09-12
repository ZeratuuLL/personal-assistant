export const deltaQuery={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',adults:1};
export function searchPayload(){return {query:'query gqlSearchOffers($offerSearchCriteria:SearchCriteria){gqlSearchOffers(offerSearchCriteria:$offerSearchCriteria){gqlOffersSets{trips{tripId}}}}',variables:{offerSearchCriteria:{
 sender:{loyaltyMember:'PRIVATE_SENTINEL'},customers:[{passengerTypeCode:'ADT',passengerId:'PRIVATE_SENTINEL'}],
 offersCriteria:{resultsPageNum:1,resultsPerRequestNum:50,pricingCriteria:{priceableIn:['CURRENCY']},flightRequestCriteria:{currentTripIndexId:'0',searchOriginDestination:[
  {origins:[{airportCode:'SEA'}],destinations:[{airportCode:'SFO'}],departureLocalTs:'2026-11-09T00:00:00'},
  {origins:[{airportCode:'SFO'}],destinations:[{airportCode:'SEA'}],departureLocalTs:'2026-11-11T00:00:00'},
 ]}}}}};}
export function offersPayload(){
 const leg={originAirportCode:'SEA',destinationAirportCode:'SFO',scheduledDepartureLocalTs:'2026-11-09T17:30:00',scheduledArrivalLocalTs:'2026-11-09T19:40:00',marketingCarrier:{carrierCode:'DL',carrierNum:'111'},operatingCarrier:{carrierCode:'DL'},duration:{dayCnt:0,hourCnt:2,minuteCnt:10},privateValue:'PRIVATE_SENTINEL'};
 return {privateValue:'PRIVATE_SENTINEL',data:{gqlSearchOffers:{gqlOffersSets:[{
  trips:[{...leg,tripId:'PRIVATE_SENTINEL',stopCnt:0,totalTripTime:leg.duration,flightSegment:[{...leg,flightSegmentNum:'1',flightLeg:[{...leg,legId:'PRIVATE_SENTINEL'}]}]}],
  offers:[{offerId:'PRIVATE_SENTINEL',soldOut:false,additionalOfferProperties:{offered:true,refundable:false},offerItems:[{retailItems:[{retailItemMetaData:{fareInformation:[{solutionId:'PRIVATE_SENTINEL',brandByFlightLegs:[{brandId:'MAIN',tripId:'PRIVATE_SENTINEL'}],farePrice:{totalFarePrice:{currencyEquivalentPrice:{roundedCurrencyAmt:212,formattedCurrencyAmt:'$212'}}}}]}}]}]}],
 }],offerDataList:{responseProperties:{tripTypeText:'ROUND_TRIP',resultsPageNum:1,pageResultCnt:1,resultsPerRequestNum:50},pricingOptions:[{pricingOptionDetail:{currencyCode:'USD',opaque:'PRIVATE_SENTINEL'}}]}}}};
}
export const searchForm=`<button>Sign out</button>
<button id="one-way-route-picker-origin-button" aria-label="Origin, Origin">SEAOrigin</button><button id="one-way-route-picker-destination-button" aria-label="Destination, Destination">SFODestination</button>
<button role="combobox" aria-label="Trip Type, Round Trip">Round Trip</button><button role="combobox" aria-label="Passenger Count, 1">1</button><button aria-label="Flight Date Field, DepartDate Nov 9 - ReturnDate Nov 11">Dates</button>
<input id="shopWithMiles" type="checkbox"><input id="flexibleDate" type="checkbox"><input id="basicFaresField" type="checkbox" checked><input id="showExtraFareOnly" type="checkbox"><input id="includeNearByAirport" type="checkbox"><input id="meeting-code-input">
<button id="findFilghtsCta">Find Flights</button>
<script>
 for(const [label,code,city,id]of [['Origin','SEA','Seattle, WA','origin'],['Destination','SFO','San Francisco, CA','destination']]){
  const button=document.querySelector('#one-way-route-picker-'+id+'-button');button.onclick=()=>{
   if(document.querySelector('idp-predictive-search-mach-core'))throw Error('Duplicate airport popup');
   const picker=document.createElement('idp-predictive-search-mach-core');picker.style.display='block';picker.innerHTML='<label>'+label+'</label><input id="predictive_search_fixture" value="'+code+'"><ul role="listbox" aria-label="predictive_search_list"></ul>';document.body.append(picker);
   const input=picker.querySelector('input');input.addEventListener('input',()=>{
    const list=picker.querySelector('ul');setTimeout(()=>{list.innerHTML='<li role="option" title="WRONG"><span class="predictive-search__list__item__content--label">WRONG</span>Wrong city</li><li role="option" title="'+code+'"><span class="predictive-search__list__item__content--label">'+code+'</span> '+city+'</li>';
     list.querySelectorAll('li').forEach(option=>option.onclick=()=>{if(option.title!==code)throw Error('Wrong airport');button.setAttribute('aria-label',label+', '+code+', '+city);button.textContent=code+' '+city;picker.remove();});
    },100);
   });
  };
 }
</script>`;
