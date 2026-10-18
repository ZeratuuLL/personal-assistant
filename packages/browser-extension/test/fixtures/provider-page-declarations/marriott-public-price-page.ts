// @ts-nocheck
// Page and payload fixtures kept from the retired marriott-public-price-page.test.ts (read by fixtureDeclarations; not a test).
const q:MarriottPublicQuery={destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2};
const label='MiamiFL, USA';
const href=(query=q)=>'https://www.marriott.com/search/findHotels.mi?'+new URLSearchParams({...marriottManagedValues(query),'destinationAddress.destination':'Miami, FL, USA'}).toString();
const destination='<label for="search-destination">Destination</label><input id="search-destination" name="destinationAddress.destination" type="text" value="Miami, FL, USA">';
const header=destination+'<button type="button">CHECK INMon, Nov 23</button><button type="button">CHECK OUTThu, Nov 26</button><button type="button" id="rooms_and_guests_section">1 Room, 2 Guests</button>';
const rate=(amount='401USD / Night',suffix='one')=>`<a href="/search/availabilityCalendar.mi?opaque=${suffix}">${amount}</a>`;
const card=(name='JW Marriott Miami',amount='401USD / Night',extra='')=>`<article class="property-card"><div><button>${name}</button><button>Go To Details opens in New window</button></div><div><div>${rate(amount)}</div></div>${extra}</article>`;
function fixture(body=card(),head=header,url=href(),query=q){
 const dom=new JSDOM(head+body,{url,runScripts:'outside-only',pretendToBeVisual:true});const w=dom.window;Object.defineProperty(w.document,'readyState',{configurable:true,get:()=> 'complete'});Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});Object.defineProperty(w,'TextEncoder',{value:TextEncoder});
 const articles=[...w.document.querySelectorAll('article')];
 articles.forEach((article,index)=>{
  article.classList.add('property-card');
  const code='P'+String(index+1).padStart(4,'0'),button=[...article.querySelectorAll('button')].find(node=>node.textContent!=='Go To Details opens in New window'),name=button?.getAttribute('aria-label')?.trim()||button?.getAttribute('title')?.trim()||button?.textContent?.trim()||`Property ${index+1}`;
  let details=article.querySelector('.details-container.standard') as HTMLElement|null;
  if(!details){details=w.document.createElement('div');details.className='details-container standard';while(article.firstChild)details.append(article.firstChild);article.append(details);}
  const data={lat:25.76+index/1000,long:-80.19,brand:'JW',marshacode:code,hwsInLanguageMissing:false,currency:'USD',price:401,hotelName:name,propMarkerLabel:name,propMarkerBedLabel:''};
  details.setAttribute('data-marsha',code);details.setAttribute('data-property',JSON.stringify(data));
  for(const anchor of [...article.querySelectorAll('a[href]')]){const raw=anchor.getAttribute('href')||'';if(raw.startsWith('/search/availabilityCalendar.mi'))anchor.setAttribute('href',`/search/availabilityCalendar.mi?propertyCode=${code}`);}
  if(!article.querySelector('.distance-value'))details.insertAdjacentHTML('beforeend',`<div class="distance-section"><span class="distance-value">${index+1} mi from destination</span></div>`);
 });
 const publicCards=articles.filter(article=>!article.closest('[hidden],.account'));
 const count=publicCards.length,chrome=w.document.createElement('div');
 chrome.innerHTML=`<button aria-label="Sort by options: Distance dropdown" type="button">Distance</button><span>1 - ${count} of ${count} Results</span><nav class="shop-pagination"><a class="shop-pagination-item active t-label-s" aria-label="1">1</a><a aria-label="NextPage" class="disabled">Next</a></nav>`;
 w.document.body.insertBefore(chrome,w.document.body.firstChild);
 const fn=vm.runInContext('('+serialized+')',dom.getInternalVMContext());return {w,hints:(pinnedHref=w.location.href)=>{const raw=fn(pinnedHref,query,label,40,null,null,'hints');assert.equal(typeof raw.then,'undefined');const value=JSON.parse(JSON.stringify(raw));assert.ok(validMarriottPriceHints(value));return value;},run:async(limit=40,_unused=Date.now(),pinnedHref=w.location.href,captureResponseStatus=true)=>{const raw=fn(pinnedHref,query,label,limit,null,null,'snapshot',captureResponseStatus);assert.equal(typeof raw.then,'undefined');const v=JSON.parse(JSON.stringify(raw));assert.ok(validMarriottPublicPricePage(v));return v;},close:()=>w.close()};
}
