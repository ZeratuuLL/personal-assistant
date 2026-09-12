// Synthetic behavior around the actual DOM selectors/text observed anonymously
// on United Nov 9–11 SEA/SFO. No captured account/cart data or credentials.
export type UnitedFixtureMode='normal'|'show-all'|'fare-variants'|'count'|'locale'|'query'|'unknown-product'|'missing-panel'|'after-mismatch'|'duplicate-selection'|'changed-excluded';
export function unitedFixturePage(mode:UnitedFixtureMode='normal',returning=false,basic=false,stream=false,pinned=false,automaticStream=false,largeCount=39):string {
 const products:Record<string,string[]>={'ECO-BASIC':['ECO-BASIC','ECONOMY','ECONOMY-UNRESTRICTED'],'ECONOMY-MERCH-EPLUS':['ECONOMY-MERCH-EPLUS','ECONOMY-UNRESTRICTED-MERCH-EPLUS'],'MIN-BUSINESS-OR-FIRST':['MIN-BUSINESS-OR-FIRST','MIN-BUSINESS-OR-FIRST-UNRESTRICTED']};
 const names={'ECO-BASIC':'Economy Basic','ECONOMY':'Economy Standard','ECONOMY-UNRESTRICTED':'Economy Flexible','ECONOMY-MERCH-EPLUS':'Economy Plus Standard','ECONOMY-UNRESTRICTED-MERCH-EPLUS':'Economy Plus Flexible','MIN-BUSINESS-OR-FIRST':'First Standard','MIN-BUSINESS-OR-FIRST-UNRESTRICTED':'First Flexible','ECO-PREMIUM':'Premium Plus Standard','ECO-PREMIUM-UNRESTRICTED':'Premium Plus Flexible'};
 if(mode==='fare-variants'){products['ECO-PREMIUM']=['ECO-PREMIUM','ECO-PREMIUM-UNRESTRICTED'];products['ECONOMY']=['ECONOMY','ECONOMY-UNRESTRICTED'];}
 const msg=(s:string)=>`<span class="AriaMessage-styles__visuallyHidden--observed">${s}</span>`;
 const info=(origin:string,destination:string,departure:string,arrival:string,duration:string)=>[msg('Departing at '+departure),msg('Arriving at '+arrival),msg('Origin City ('+origin+')'),msg('Duration '+duration),msg('Destination City ('+destination+')')].join('');
 const flights=returning?[['2279','4:17 PM','6:33 PM',237],['2163','5:31 PM','7:48 PM',247]]:[['677','5:23 PM','7:38 PM',157],['1334','7:35 PM','9:50 PM',147],['5402','8:18 PM','10:43 PM',127]];
 if(mode==='show-all'){flights.splice(0,flights.length,...Array.from({length:largeCount},(_,i)=>[String(600+i),i===0?'5:23 PM':'7:35 PM',i===0?'7:38 PM':'9:50 PM',157+i]));}
 if(mode==='duplicate-selection'&&!returning)flights[1]![0]='677';
 const rows=flights.map(([number,departure,arrival,base],i)=>{
  const origin=returning?'SFO':'SEA',destination=returning?'SEA':'SFO';
  const duration=returning?(i===0?'2 hours and 16 minutes':'2 hours and 17 minutes'):(i===2?'2 hours and 25 minutes':'2 hours and 15 minutes');
  const details=`<div role="list" class="FlightDetailCard-styles__segments--observed"><div><div class="FlightDetailCard-styles__detailflightInfo--observed">${info(origin,destination,String(departure),String(arrival),duration)}${msg('Flight number UA '+number+'. Aircraft (Observed aircraft)')}</div></div></div>`;
  const summary=`<div class="FlightBaseCard-styles__flightBaseCardContainer--observed"><div class="FlightBaseCard-styles__flightHeaderRight--observed">NONSTOP</div>${info(origin,destination,String(departure),String(arrival),duration)}${msg('Flight Number UA '+number+'. Aircraft Observed aircraft')}<button data-details aria-label="Details for the flight: UA ${number}" aria-expanded="false">Details</button></div>`;
  const cells=Object.keys(products).filter(c=>c!=='ECONOMY').map(baseCabin=>{const cabin=mode==='fare-variants'&&i===1&&baseCabin==='ECO-BASIC'?'ECONOMY':baseCabin;
   if(mode==='fare-variants'&&(baseCabin==='ECO-PREMIUM'&&i===0||baseCabin==='ECONOMY-MERCH-EPLUS'&&i===2))return `<div role="gridcell" aria-describedby="${baseCabin==='ECO-PREMIUM'?'ECO-PREMIUM-BASIC':baseCabin}"><div class="PriceCard-styles__notAvailable--observed">Not available</div><div style="display:none">From USD 0</div></div>`;
   return `<div role="gridcell" aria-describedby="${mode==='unknown-product'&&cabin==='ECO-BASIC'?'UNOBSERVED':cabin}"><button data-cabin="${cabin}" aria-labelledby="priceCardContent-${i}-${cabin}" aria-expanded="false"><span id="priceCardContent-${i}-${cabin}">From $${base}</span></button><button style="display:none">Mobile decoy $1</button></div>`;}).join('');
  return `<div role="row" class="Flight-styles__flightContainer--observed" data-index="${i}" data-price="${base}">${summary}<div data-details-slot data-html="${details.replaceAll('&','&amp;').replaceAll('"','&quot;')}"></div>${cells}<div data-fare-slot></div></div>`;
 }).join('');
 return `<!doctype html><html><head>${pinned?'<script src="https://www.united.com/main.13abc244ae654c5d84e3.js"></script><script src="https://www.united.com/runtime.a70473fcd79962e34b8d.js"></script>':''}</head><body><button aria-label="Currently in English ${mode==='locale'?'Canada':'United States'} $ enter to change"></button><input id="airport-autocomplete-.swap0.fromTrip" value="${mode==='query'?'PDX':'SEA'}"><input id="airport-autocomplete-.swap0.toTrip" value="SFO"><select name="FSRSearch.swap0.travelType"><option value="money">Money</option></select><h2>${returning?'Return on: November 11':'DEPART ON: November 9'}</h2><p>All fares shown are the total price roundtrip, per person.</p>${rows}<div>Displaying ${flights.length} of ${mode==='count'?flights.length+1:flights.length}</div><script>
 const products=${JSON.stringify(products)},names=${JSON.stringify(names)},returning=${returning},basic=${basic},mode=${JSON.stringify(mode)};
 const rows=Array.from(document.querySelectorAll('[data-index]'));
 let streamStarted=false;
 const flightStream=()=>{if(!${stream}||streamStarted)return;streamStarted=true;fetch('/api/flight/'+(returning?'SelectAndFetchSSENestedFlights':'FetchSSENestedFlights'),{method:'POST'}).then(r=>r.text()).catch(()=>{});};
 // Synthetic driver emits this event after the real observer installation finishes.
 if(${automaticStream})window.addEventListener('fixture-flight-stream',flightStream);
 for(const row of rows){
  const detail=row.querySelector('[data-details]'),slot=row.querySelector('[data-details-slot]');
  const clear=()=>{row.querySelector('[data-fare-slot]').innerHTML='';row.querySelectorAll('[data-cabin]').forEach(b=>b.setAttribute('aria-expanded','false'));};
  detail.onclick=()=>{window.recordDetailOpen?.(returning,Number(row.dataset.index));flightStream();if(mode==='changed-excluded')Array.from(rows.at(-1).querySelectorAll('span')).find(n=>n.textContent.startsWith('Flight Number ')).textContent='Flight Number UA 999. Aircraft Observed aircraft';clear();detail.setAttribute('aria-expanded','true');setTimeout(()=>slot.innerHTML=slot.dataset.html,50);};
  row.querySelectorAll('[data-cabin]').forEach(button=>button.onclick=()=>{
   window.recordFareOpen?.(returning,Number(row.dataset.index));
   clear();slot.innerHTML='';detail.setAttribute('aria-expanded','false');button.setAttribute('aria-expanded','true');if(mode==='missing-panel')return;
   const family=button.dataset.cabin,keys=products[family].filter(k=>!returning||basic||k!=='ECO-BASIC');
   setTimeout(()=>{
    const target=row.querySelector('[data-fare-slot]');
    target.innerHTML=keys.map(k=>{const offset=Object.keys(names).indexOf(k)*80,price=Number(row.dataset.price)+offset;return '<div role="group" aria-labelledby="fare-option-label-'+k+'"><span>'+names[k]+'</span>'+(returning?'':'<div>From</div>')+'<div class="NestedPriceCards-styles__priceContent--observed">$'+price+'</div>'+(k==='ECO-BASIC'?'<label><input type="checkbox">Basic Economy works for me.</label>':'')+'<button data-select="'+k+'" aria-label="Select '+names[k]+'" '+(k==='ECO-BASIC'?'disabled':'')+'>Select</button></div>';}).join('');
    target.querySelectorAll('input').forEach(c=>c.onchange=()=>setTimeout(()=>c.closest('[role=group]').querySelector('[data-select]').disabled=!c.checked,20));
    target.querySelectorAll('[data-select]').forEach(b=>b.onclick=()=>{window.recordSelection?.(returning);if(returning)throw Error('Return purchase must never be selected');const u=new URL(location.href);u.searchParams.set('px','1,0,0,0,0,0,0');u.searchParams.set('idx','2');u.searchParams.set('fixtureBasic',String(b.dataset.select==='ECO-BASIC'));location.href=u.href;});
   },50);
  });
 }
 if(mode==='show-all'){
  rows.slice(35).forEach(r=>r.style.display='none');
  const counter=Array.from(document.querySelectorAll('div')).find(n=>n.children.length===0&&/^Displaying /.test(n.textContent));
  const parent=document.createElement('section');counter.replaceWith(parent);parent.append(counter);counter.textContent='Displaying 35 of '+rows.length;
  const button=document.createElement('button');button.textContent='Show all';parent.append(button);
  document.body.dataset.showAllClicks='0';button.onclick=()=>{document.body.dataset.showAllClicks=String(Number(document.body.dataset.showAllClicks)+1);window.recordShowAll?.();rows.forEach(r=>r.style.display='');counter.textContent='Displaying '+rows.length+' of '+rows.length;};
 }
 </script></body></html>`;
}
