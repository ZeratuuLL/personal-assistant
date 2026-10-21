import { accountStepLines } from '../comparison.js';
import { connectorStepLines } from '../connector/diagnostics.js';
import { pageStepLines } from '../connector/page-budget.js';
import { ihgErrorDisplay } from '../providers/ihg/errors.js';
import { hotelSourceCatalog } from '../sources.js';
import type { Part,Section } from './dispatch.js';
import { hotelLabels,rateLabels,roomLabels,type Label } from './names.js';
import type { HotelPage,PointsBalance,RoomPage,SearchPage,ShownAmount } from './reader.js';
import { commandLine,type HotelEntry,type LayerCommand,type LayerQuery,type RoomEntry } from './request.js';

// Text for an agent reader: every name is printed exactly as the next command takes it.
const amount=(shown:ShownAmount)=>`${shown.amount} ${shown.unit}${shown.taxes?', '+shown.taxes:''} (${shown.label})`;
const name=(printed:Label)=>printed.label+(printed.ambiguous?' (cannot be told apart; not selectable)':'');
const when=(part:Part)=>part.cached?`Saved at ${part.observedAt}: an identical request within 60 minutes; no page was loaded.`:`Read live at ${part.observedAt}.`;
function searchLines(page:SearchPage):string[] {
 const printed=hotelLabels(page.hotels);
 return [`Coverage: ${page.coverage}`,page.hotels.length?'Hotels (name for --hotels | location | distance | starting price):':'No hotels listed.',
  ...page.hotels.map((hotel,i)=>`- ${name(printed[i]!)} | ${hotel.location??'location not shown'} | ${hotel.distance??'distance not shown'} | ${typeof hotel.price==='string'?hotel.price:amount(hotel.price)}`)];
}
function openLines(pages:HotelPage[]):string[] {
 return pages.flatMap(page=>{
  if(page.status==='not read')return [`${page.hotel}: not read (${page.reason})`];
  const printed=roomLabels(page.rooms);
  return [page.hotel,`  Address: ${page.address??'not shown on the hotel page'}`,`  Amenities and policies: ${page.amenities.join('; ')||'none listed'}`,
   'text' in page.information?`  Parking and amenities: ${page.information.text}`:`  Parking and amenities not extracted: ${page.information.failure}`,
   page.rooms.length?'  Room types (name for --rooms | description):':'  No room types listed.',...page.coverage?[`  Coverage: ${page.coverage}`]:[],...page.rooms.map((room,i)=>`  - ${name(printed[i]!)} | ${room.description??'no description shown'}`)];
 });
}
function roomsLines(pages:RoomPage[]):string[] {
 return pages.flatMap(page=>{
  const title=`${page.hotel} | ${page.room}`;
  if(page.status==='not read')return [`${title}: not read (${page.reason})`];
  if(page.status==='no longer listed')return [`${title}: no longer listed; room types listed now: ${page.listed.join('; ')||'none'}`];
  const printed=rateLabels(page.rates);
  return [title,`  ${page.summary}`,...page.description?[`  Room: ${page.description}`]:[],...page.features.length?[`  Features: ${page.features.join('; ')}`]:[],
   page.rates.length?'  Rates (label for verify | amount | cancellation | payment options):':'  No rates listed.',
   ...page.rates.map((rate,i)=>`  - ${name(printed[i]!)} | ${amount(rate.amount)} | ${rate.cancellation??'cancellation not shown'} | ${rate.payment??'payment options not shown'}`),
   ...page.verify.map((label,i)=>`  Verify ${label}: ${page.verified[i]}`)];
 });
}
const stepLines=(section:Section)=>{const step=section.failure?.step;return [...section.source==='ihg'?ihgErrorDisplay(step):accountStepLines(step),...connectorStepLines(step),...pageStepLines(step)];};

/** The exact next commands, filled in with the first selectable names of each provider. */
export function nextLines(command:LayerCommand,sections:Section[]):string[] {
 const queries=[...new Map(sections.flatMap(section=>section.parts.map(part=>[JSON.stringify(part.query),part.query!] as const))).values()];
 return command==='points'?[]:queries.flatMap(query=>{
  const picks=sections.flatMap(section=>{
   const part=section.parts.find(part=>JSON.stringify(part.query)===JSON.stringify(query));
   const target={source:section.source,profile:section.profile},source=section.source;
   if(command==='search'){const hotel=hotelLabels((part?.result as SearchPage|undefined)?.hotels??[]).find(label=>!label.ambiguous);return hotel?[{target,entry:{source,hotel:hotel.label} as HotelEntry}]:[];}
   for(const page of (part?.result??[]) as (HotelPage|RoomPage)[]){
    if(page.status!=='read')continue;
    if(command==='open'){const room=roomLabels((page as HotelPage&{status:'read'}).rooms).find(label=>!label.ambiguous);if(room)return [{target,entry:{source,hotel:page.hotel,room:room.label} as RoomEntry}];}
    else{const rooms=page as RoomPage&{status:'read'},rate=rateLabels(rooms.rates).find(label=>!label.ambiguous);if(rate)return [{target,entry:{source,hotel:rooms.hotel,room:rooms.room,verify:[rate.label]} as RoomEntry}];}
   }
   return [];
  });
  if(!picks.length)return [];
  const entries=picks.map(pick=>pick.entry);
  return [commandLine(command==='search'?'open':'rooms',picks.map(pick=>pick.target),command==='search'?{query,hotels:entries}:{query,rooms:entries as RoomEntry[]})];
 });
}
export function renderLayer(command:LayerCommand,sections:Section[]):string {
 const lines:string[]=[];
 for(const section of sections){
  lines.push(`## ${hotelSourceCatalog[section.source].label} (profile ${section.profile})`);
  for(const part of section.parts){
   const query=part.query as LayerQuery;
   if(command==='search')lines.push(`Stay ${query.checkIn} → ${query.checkOut}. ${when(part)}`,`Query (pass as --query): ${JSON.stringify(query)}`,...searchLines(part.result as SearchPage));
   else if(command==='points'){const points=part.result as PointsBalance;lines.push(when(part),`${points.program} balance: ${points.balance}`);}
   else lines.push(when(part),...command==='open'?openLines(part.result as HotelPage[]):roomsLines(part.result as RoomPage[]));
  }
  if(section.failure)lines.push(`${section.failure.code}: ${section.failure.message}`,...stepLines(section));
  if(section.notRun.length)lines.push(`Not run after that failure: ${section.notRun.map(query=>`${query.checkIn} → ${query.checkOut}`).join('; ')}`);
  lines.push('');
 }
 const next=nextLines(command,sections);
 if(next.length)lines.push('Next (examples with the first selectable names; list the names you choose, exactly as printed above):',...next.map(line=>`Next: ${line}`));
 return lines.join('\n').trimEnd();
}
/** Ordinary JSON: the same sections without any provider's private records. */
export const layerJSON=(command:LayerCommand,sections:Section[])=>JSON.parse(JSON.stringify({command,sections,next:nextLines(command,sections)},(key,value)=>key==='ref'?undefined:value));
