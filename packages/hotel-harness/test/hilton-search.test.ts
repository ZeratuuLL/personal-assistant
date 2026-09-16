import test from 'node:test';
import assert from 'node:assert/strict';
import {assertHiltonResponseAccessible,hiltonErrorDocument,hiltonSearchParametersMatch,loadHiltonRooms,parseHiltonCatalog,resolveHiltonDestination,searchHiltonPage,validateHiltonAvailabilityRequest} from '../src/hilton-search.js';
import type {HotelQuery} from '../src/types.js';
const query:HotelQuery={source:'hilton',profile:'synthetic',destination:'Miami, Florida, USA',checkIn:'2026-11-23',checkOut:'2026-11-25',occupancy:[{adults:1,childAges:[]}],currency:'USD',payments:['cash','points']};
const searchURL='https://www.hilton.com/en/search/?query=Miami%2C%20Florida%2C%20USA&placeId=dx-location%3A%3Alocality%3A%3Aus%3A%3Afl%3A%3Amiami&arrivalDate=2026-11-23&departureDate=2026-11-25&flexibleDates=false&numRooms=1&numAdults=1&numChildren=0&room1ChildAges=&room1AdultAges=&specialRateTokens=&sortBy=DISTANCE';
// Reduced public data structure. Rates are intentional traps: directory lead
// prices describe the next30 days, not the selected November stay.
const catalog=()=>({props:{pageProps:{pageData:{match:{name:query.destination,id:'dx-location::locality::us::fl::miami'},
 ctyhocnList:{hotelList:[{ctyhocn:'MIADTHF'}]},hotelSummaryOptions:{_hotels:{totalSize:1},brands:[{code:'HI',name:'Hilton'}],hotels:[{
 ctyhocn:'MIADTHF',name:'Hilton Miami Downtown',brandCode:'HI',address:{addressFmt:'1601 Biscayne Blvd, Miami, Florida, 33132, USA'},
 localization:{currencyCode:'USD'},distance:1.19,display:{open:true,resEnabled:true},
 leadRate:{lowest:{rateAmount:149,ratePlanCode:'ADVANCE',ratePlan:{ratePlanName:'Honors Discount Non-refundable'}},hhonors:{lead:{dailyRmPointsRate:50000}}},
 }]}}}}});
const request=()=>({operationName:'shopMultiPropAvail',variables:{language:'en',ctyhocns:['MIADTHF'],input:{guestId:0,guestLocationCountry:'US',arrivalDate:query.checkIn,departureDate:query.checkOut,
 numAdults:1,numChildren:0,numRooms:1,childAges:[],ratePlanCodes:[],rateCategoryTokens:[],specialRates:{aaa:false,aarp:false,corporateId:'',governmentMilitary:false,groupCode:'',hhonors:false,lta:false,pnd:'',offerId:null,promoCode:'',senior:false,smb:false,travelAgent:false,teamMember:false,familyAndFriends:false,owner:false,ownerHGV:false}}}});

test('Hilton exact destination selection distinguishes Miami Florida from Oklahoma',()=>{
 const options=[{name:'Miami',detail:'Florida, USA'},{name:'Miami',detail:'Oklahoma, USA'},{name:'Miami Beach',detail:'Florida, USA'}];
 assert.deepEqual(resolveHiltonDestination('miami, florida, usa',options),{index:0,label:'Miami, Florida, USA'});
 assert.throws(()=>resolveHiltonDestination('Miami',options),{code:'DESTINATION_AMBIGUOUS'});
 assert.deepEqual(resolveHiltonDestination('Miami Beach',options),{index:2,label:'Miami Beach, Florida, USA'});
 assert.throws(()=>resolveHiltonDestination('Miami',[]),{code:'DESTINATION_AMBIGUOUS'});
 assert.deepEqual(resolveHiltonDestination('Seattle, Washington, USA',[{name:'Seattle',detail:'Washington, USA'}]),{index:0,label:'Seattle, Washington, USA'});
});

test('Hilton catalog never leaks generic lead cash/points or static open status into dated availability',()=>{
 const parsed=parseHiltonCatalog(catalog(),query.destination),hotel=parsed.hotels[0]!;
 assert.equal(parsed.placeId,'dx-location::locality::us::fl::miami');
 assert.equal(hotel.availability,'UNVERIFIED');assert.equal(hotel.distanceKm,1.19*1.609344);
 for(const field of ['baseAmount','amountAfterTax','rooms','pointsChecked','roomLink'])assert.equal(field in hotel,false);
 assert.throws(()=>parseHiltonCatalog(catalog(),'Seattle, Washington, USA'),{code:'SITE_CHANGED'});
});

test('Hilton incomplete/mixed catalog coverage and unknown currency fail closed',()=>{
 for(const mutate of [
  (value:any)=>{value.props.pageProps.pageData.hotelSummaryOptions._hotels.totalSize=2;},
  (value:any)=>{value.props.pageProps.pageData.ctyhocnList.hotelList[0].ctyhocn='OTHER';},
  (value:any)=>{value.props.pageProps.pageData.hotelSummaryOptions.hotels[0].localization.currencyCode='';},
  (value:any)=>{value.props.pageProps.pageData.hotelSummaryOptions.hotels[0].distance=-1;},
 ]){const value=catalog();mutate(value);assert.throws(()=>parseHiltonCatalog(value,query.destination),{code:'SITE_CHANGED'});}
});

test('Hilton dated navigation verifies destination, dates, occupancy and no flexible/special-rate search',()=>{
 assert.equal(hiltonSearchParametersMatch(new URL(searchURL),query.destination,query,'dx-location::locality::us::fl::miami'),true);
 for(const [key,value] of [['query','Seattle, Washington, USA'],['arrivalDate','2026-11-24'],['departureDate','2026-11-26'],['numAdults','2'],['numRooms','2'],['numChildren','1'],['flexibleDates','true'],['specialRateTokens','AAA'],['room1ChildAges','3'],['placeId','other']]){
  const url=new URL(searchURL);url.searchParams.set(key!,value!);
  assert.equal(hiltonSearchParametersMatch(url,query.destination,query,'dx-location::locality::us::fl::miami'),false,key);
 }
 const duplicate=new URL(searchURL);duplicate.searchParams.append('numAdults','2');
 assert.equal(hiltonSearchParametersMatch(duplicate,query.destination,query),false);
 const wrongOrigin=new URL(searchURL);wrongOrigin.hostname='example.com';assert.equal(hiltonSearchParametersMatch(wrongOrigin,query.destination,query),false);
});

test('Hilton pricing request must cover exact dates/occupancy and unrestricted cash rates',()=>{
 assert.doesNotThrow(()=>validateHiltonAvailabilityRequest(request(),query));
 for(const mutate of [
  (value:any)=>{value.variables.input.arrivalDate='2026-11-24';},
  (value:any)=>{value.variables.input.departureDate='2026-11-26';},
  (value:any)=>{value.variables.input.numAdults=2;},
  (value:any)=>{value.variables.input.numRooms=2;},
  (value:any)=>{value.variables.input.childAges=[8];},
  (value:any)=>{value.variables.input.specialRates.hhonors=true;},
  (value:any)=>{value.variables.input.specialRates.corporateId='some-rate';},
  (value:any)=>{value.variables.ctyhocns.push('MIADTHF');},
 ]){const value=request();mutate(value);assert.throws(()=>validateHiltonAvailabilityRequest(value,query),{code:'SITE_CHANGED'});}
});

test('Hilton denied JSON is recognized even with HTTP200; unrelated failures do not imply expired login',()=>{
 for(const status of [200,403,429])assert.throws(()=>assertHiltonResponseAccessible(status,{errors:[{code:403,message:'Forbidden'}]}),{code:'ACCESS_DENIED'});
 assert.throws(()=>assertHiltonResponseAccessible(200,{errors:[{code:500,message:'Internal error'}]}),{code:'SITE_CHANGED'});
 assert.throws(()=>assertHiltonResponseAccessible(500,{}),{code:'NETWORK_ERROR'});
 assert.equal(hiltonErrorDocument('SOMETHING WENT WRONG\nReference No. synthetic','Hilton Page Reference Code'),true);
 assert.equal(hiltonErrorDocument('May be available','Miami Hotels'),false);
});

test('unverified child pricing and legacy room contracts cannot pretend to be empty successful search',async()=>{
 const page={} as any;
 await assert.rejects(searchHiltonPage(page,{...query,occupancy:[{adults:2,childAges:[8]}],currency:'USD',payments:['cash','points']}),{code:'OCCUPANCY_UNSUPPORTED',step:'hilton-child-pricing-unverified'});
 await assert.rejects(loadHiltonRooms(page,query,{} as any,query.destination),{code:'PRICING_UNAVAILABLE',step:'hilton-room-contract-unverified'});
});

const browserEnabled=process.env.HOTEL_BROWSER_TEST==='1';
test('Hilton ordinary navigation reports blocked pricing and rejects unrecognized successful inventory', {skip:!browserEnabled},async()=>{
 const {chromium}=await import('playwright-core');
 const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,chromiumSandbox:true});
 try{
  for(const status of [403,200]){
   const page=await browser.newPage();let pricingRequests=0;
   const payload=request();
   await page.route('https://www.hilton.com/**',async route=>{
    if(new URL(route.request().url()).pathname==='/graphql/customer'){
     pricingRequests++;
     await route.fulfill({status,contentType:'application/json',body:JSON.stringify(status===403?{errors:[{code:403,message:'Forbidden'}]}:{data:{shopMultiPropAvail:[]}})});
     return;
    }
    await route.fulfill({contentType:'text/html',body:`<!doctype html><html><body>
     <select><option>USD - US Dollar</option></select>
     <input name="query" role="combobox" value="Miami, Florida, USA">
     <div role="listbox" hidden><div role="option"><span data-testid="autocomplete-text">Miami</span><span>Florida, USA</span></div><div role="option"><span data-testid="autocomplete-text">Miami</span><span>Oklahoma, USA</span></div></div>
     <button id="shop-form-dates" aria-label="Check-in Add dates,  Check-out Add dates">Dates</button>
     <div id="calendar" hidden>
      <button id="arrival">Choose Monday, November 23, 2026 as your Check-in date.</button>
      <button id="departure">Choose Wednesday, November 25, 2026 as your Check-out date.</button>
      <label><input type="checkbox" name="dates.datesFlex">Shop by price</label><button id="done">Done</button>
     </div>
     <button id="update">Update</button>
     <script>
      const input=document.querySelector('input[name=query]'),list=document.querySelector('[role=listbox]');
      input.addEventListener('keydown',event=>{if(event.key==='ArrowDown')list.hidden=false;});
      list.firstElementChild.onclick=()=>{input.value='Miami, Florida, USA';list.hidden=true;};
      document.querySelector('#shop-form-dates').onclick=()=>document.querySelector('#calendar').hidden=false;
      document.querySelector('#done').onclick=()=>{document.querySelector('#calendar').hidden=true;document.querySelector('#shop-form-dates').setAttribute('aria-label','Check-in November 23, 2026,  Check-out November 25, 2026');};
      document.querySelector('#update').onclick=()=>{history.pushState({},'',${JSON.stringify(searchURL)});fetch('/graphql/customer',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(${JSON.stringify(payload)})});};
     </script></body></html>`});
   });
   await assert.rejects(searchHiltonPage(page,query),status===403?{code:'ACCESS_DENIED',step:'hilton-pricing'}:{code:'PRICING_UNAVAILABLE',step:'hilton-availability-contract-unverified'});
   assert.equal(pricingRequests,1);
   await page.close();
  }
 }finally{await browser.close();}
});
