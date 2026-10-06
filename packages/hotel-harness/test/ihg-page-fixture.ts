import { buildSync } from 'esbuild';
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import type { IhgPriceResult } from '../../browser-extension/src/hotel/providers/ihg/protocol.js';
import { normalizeIhgHotel } from '../src/providers/ihg/normalize.js';
import type { HotelQuery } from '../src/types.js';

const bundle=buildSync({entryPoints:[fileURLToPath(new URL('../../browser-extension/src/hotel/providers/ihg/search-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',globalName:'exports'});
const context=vm.createContext({});vm.runInContext(bundle.outputFiles[0]!.text,context);
const source=vm.runInContext('exports.ihgOffersPage.toString()',context);
// Exercise the deployed, standalone page function before the harness projection.
export async function projectNativeOffers(payload:unknown,code:string,query:HotelQuery){
 const q={destination:query.destination,checkIn:query.checkIn,checkOut:query.checkOut,adults:query.occupancy[0]!.adults,currency:query.currency,payments:query.payments};
 const url=new URL('https://www.ihg.com/hotels/us/en/find-hotels/hotel-search');
 const month=(iso:string)=>String(Number(iso.slice(5,7))-1).padStart(2,'0')+iso.slice(0,4);
 for(const [k,v] of Object.entries({qDest:q.destination,qCiD:String(Number(q.checkIn.slice(8))),qCoD:String(Number(q.checkOut.slice(8))),qCiMy:month(q.checkIn),qCoMy:month(q.checkOut),qAdlt:String(q.adults),qRms:'1',qChld:'0',qRtP:'6CBARC'}))url.searchParams.set(k,v);
 const room=new URL(url);room.pathname='/hotels/us/en/find-hotels/select-roomrate';room.searchParams.delete('qRtP');room.searchParams.set('qAAR','6CBARC');room.searchParams.set('qSlH',code);
 const dom=new JSDOM('<main></main>',{url:url.href,runScripts:'outside-only'}),w=dom.window;
 Object.assign(w,{TextEncoder,APIGEE_ENDPOINT:'https://apis.ihg.com/',APIGEE_APIKEY_VALUE:'SYNTHETIC_TEST_KEY',IHG_Page:{Data:{brand:'6c',language:'en',country:'us',locale:'us/en'}},fetch:async()=>({status:200,ok:true,headers:{get:(key:string)=>key==='content-type'?'application/json':null},text:async()=>JSON.stringify(payload)})});
 try{
  const property={code,name:'Example Hotel',address:'Test address',brand:'Holiday Inn',availability:'AVAILABLE',distanceKm:null,rating:null,roomLink:room.href};
  const result=JSON.parse(JSON.stringify(await vm.runInContext('('+source+')',dom.getInternalVMContext())(url.href,url.href,q,q.destination,property)));
  if(result.status!=='ready')throw new Error(result.status+':'+result.phase);
  return normalizeIhgHotel(query,{hotels:[result.hotel],resolvedDestination:q.destination,observedAt:Date.now(),candidateHotels:1,scannedHotels:1,rewardSummary:result.rewardSummary} as IhgPriceResult).offers;
 }finally{w.close();}
}
