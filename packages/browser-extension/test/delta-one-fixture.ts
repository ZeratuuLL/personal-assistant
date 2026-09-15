import {deltaDomFixturePage} from './delta-dom-search-fixture.js';
// The HNL-observed native-code/brand/sold-out shapes use the existing synthetic
// route scaffold. Return Delta One family labels are conservative fixture cases,
// not evidence of a live return or of an exact Delta One fare experience.
export function deltaOneFixturePage(back=false,experience='Main Classic',selectedFlight='DL3991'):string {
 return deltaDomFixturePage('normal',back,experience,selectedFlight)+`<script>
 setTimeout(()=>{
  const header=document.querySelector('#mach-cabin-header-desktop-CFIRST');if(header){header.id='mach-cabin-header-desktop-CDPS';header.textContent='Delta Premium Select';}
  document.body.insertAdjacentHTML('beforeend','<span id="mach-cabin-header-desktop-CD1">Delta One</span>');
  document.querySelectorAll('[id^="flight-results-grid-"]').forEach((row,index)=>{
   const cell=document.createElement('div');cell.id='grid-row-'+index+'-fare-cell-desktop-CD1';cell.className='fare-cell-desktop';
   const sold=${back} ? index===1 : index!==1;
   cell.innerHTML=sold?'<div class="sold-out-fare-cell">Sold Out</div>':(${back}?'<a class="brand-name">Delta One</a>':'<a class="brand-name">Delta First,</a><a class="brand-name">Delta One</a>')+'<span class="currency-symbol">$</span><span class="rounded-amount">1250</span><div class="fare-cell-trip-type">Round Trip</div>';
   cell.onclick=()=>{window.recordFareOpen?.(${back},index,'CD1');throw Error('Unquotable Delta One must not open');};row.append(cell);
  });
 },250);
 </script>`;
}
