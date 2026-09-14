import {deltaDomFixturePage} from './delta-dom-search-fixture.js';
// Eight-row/four-column HNL shape: two usable nonstops, five classified mixed
// connections and one unfamiliar partner label. Schedules remain synthetic.
export function deltaSummaryFixturePage(back=false,experience='Main Classic',selectedFlight='DL351'):string {
 const body=deltaDomFixturePage('normal',back,experience,selectedFlight).replace(' const returning=',` const nonstop=outward[0],connection=outward[1],late=outward[2];
 const renamed=(row,numbers)=>({...row,flights:numbers,segments:row.segments.map((s,i)=>({...s,flightNumber:numbers[i]}))});
 outward.splice(0,outward.length,renamed(nonstop,['DL351']),renamed(late,['DL419']),...Array.from({length:6},(_,i)=>renamed(connection,i===4?['DL344','AS1195']:['DL'+(700+i),'DL'+(800+i)])));
 const returning=`).replaceAll('SFO','HNL').replace('<!doctype html>','<!doctype html><meta charset="utf-8">');
 return body+`<script>setTimeout(()=>{
 const back=${back};
 const header=document.querySelector('#mach-cabin-header-desktop-CFIRST');if(header){header.id='mach-cabin-header-desktop-CDPS';header.textContent='Delta Premium Select';}
 document.body.insertAdjacentHTML('beforeend','<span id="mach-cabin-header-desktop-CD1">Delta One</span>');
 document.querySelectorAll('[id^="flight-results-grid-"]').forEach((row,index)=>{
  const cell=document.createElement('div');cell.id='grid-row-'+index+'-fare-cell-desktop-CD1';cell.className='fare-cell-desktop';
  cell.innerHTML=(back||index<2)?'<div class="sold-out-fare-cell">Sold Out</div>':'<a class="brand-name">Delta First,</a><a class="brand-name">Delta One®</a><span class="currency-symbol">$</span><span class="rounded-amount">1250</span><div class="fare-cell-trip-type">Round Trip</div>';
  cell.onclick=()=>{window.recordFareOpen?.(back,index,'CD1');throw Error('Unquotable native family must not open');};row.append(cell);
  if(back&&index===1||!back&&index===6){const partner=row.querySelector('.fare-cell-desktop');if(!back)partner.id='grid-row-'+index+'-fare-cell-desktop-CMAIN';partner.innerHTML='<a class="brand-name">Unclassified Partner Fare</a>';}
 });
 },250);</script>`;
}
