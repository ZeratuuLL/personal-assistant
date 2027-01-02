// United's flight results page, read and operated locally through generic
// primitives. This is the former extension page function (united-search-page.ts)
// expressed as bounded selector reads and guarded clicks: the same selectors, page
// copy, query checks, row parsing and row keys, and the same closed results.
// Product names and the supported columns and fares stay in page-policy/united-fares.ts.
import type {BatchStep,ReadRow} from '../../../../browser-extension/src/primitives/wire.js';
import type {UnitedPageObservation,UnitedParserFailure,UnitedSelectorSite} from './parser-diagnostic.js';
import type {UnitedPageAction,UnitedPageInput,UnitedPageResult,UnitedPageRow,UnitedColumn,UnitedSegment,UnitedFareGroup,UnitedSearchFailure,UnitedListDiagnostic} from './protocol.js';
import {readEvery,UnitedStaleError,unitedOrigin,type Query,type UnitedTab} from './page.js';
import {flightTrace,labelWord} from '../../flight-trace.js';

const S={
 // Page-level leaves only: the loading text, fare copy and counter sit outside the
 // flight rows, whose 1000+ leaves (r2 live) would push the scan past one read.
 leaves:['div','span','p'].map(t=>`${t}:not([role="row"][class*="Flight-styles__flightContainer--"] *):not(:has(*))`).join(','),
 row:'[role="row"][class*="Flight-styles__flightContainer--"]',
 summary:'[class*="FlightBaseCard-styles__flightBaseCardContainer--"]',
 summaryFamily:'[class*="flightBaseCardContainer"]',
 stops:'[class*="FlightBaseCard-styles__flightHeaderRight--"],[class*="FlightInfoBlock-styles__stopsLabel--"]',
 stopsFamily:'[class*="flightHeaderRight"]',
 currentStopClass:'FlightInfoBlock-styles__stopsLabel--',
 currentStopPlace:':scope > div[class*="__flightBaseCardContainer__block--"] > div[class*="FlightInfoBlock-styles__flightInfo--"] > [class*="FlightInfoBlock-styles__stopsLabel--"]',
 aria:'[class*="AriaMessage-styles__visuallyHidden--"]',
 arrival:'[class*="FlightInfoBlock-styles__specialMsg--"]',
 stopSection:'[class*="FlightBaseCard-styles__stopSection--"]',
 bold:'[class*="FlightBaseCard-styles__bold--"]',
 cell:'[role="gridcell"][aria-describedby]',
 notAvailable:'[class*="PriceCard-styles__notAvailable--"]',
 fareButton:'button[aria-labelledby*="priceCardContent-"]',
 details:'button[aria-label^="Details for the flight:"]',
 segments:'[class*="FlightDetailCard-styles__segments--"][role="list"]',
 segmentInfo:'[class*="FlightDetailCard-styles__detailflightInfo--"]',
 advisories:'[aria-label="advisories"]',
 operator:'[class*="FlightDetailCard-styles__nonUAOperating--"]',
 group:'[role="group"][aria-labelledby^="fare-option-label-"]',
 price:'[class*="NestedPriceCards-styles__priceContent--"]',
 checkbox:'input[type="checkbox"]',
 select:'button[aria-label^="Select "]',
 heading:'h2',
 nearby:'h2[id^="alert-header-"]',
 locale:'button[aria-label]',
 travelType:'select[name="FSRSearch.swap0.travelType"]',
 from:'[id="airport-autocomplete-.swap0.fromTrip"]',
 to:'[id="airport-autocomplete-.swap0.toTrip"]',
 controls:'button,[role="button"]',
} as const;
const months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const fullMonths=['January','February','March','April','May','June','July','August','September','October','November','December'];
const failures=['query-mismatch','page-unrecognized','incomplete-results','results-count-partial','results-limit','results-duplicate-rows','unsupported-products','date-unrecognized','fare-unrecognized','selection-unavailable'] as const;
class Refusal {constructor(readonly reason:UnitedSearchFailure,readonly label:UnitedParserFailure='unknown'){}}
const refuse=(reason:UnitedSearchFailure,label:UnitedParserFailure='unknown'):never=>{throw new Refusal(reason,label);};
const clean=(s:string|null|undefined)=>(s??'').replace(/\s+/g,' ').trim();
const attr=(row:ReadRow,name:string)=>row.attributes?.find(a=>a.name===name)?.value??null;
const visibleRows=(rows:readonly ReadRow[])=>rows.filter(r=>r.visible===true);
const count=(n:number)=>n===0?'0':n===1?'1':'many';
const civilAdd=(d:string,days:number)=>new Date(Date.parse(d+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);
const minutes=(s:string,label:UnitedParserFailure='duration')=>{
 const m=/^(?:(\d+) hours?(?: and )?)?(?:(\d+) minutes?)?$/.exec(s);
 if(!m||!m[1]&&!m[2])return refuse('page-unrecognized',label);const n=Number(m[1]??0)*60+Number(m[2]??0);
 if(n<0||n>10080)return refuse('page-unrecognized',label);return n;
};
const clock=(s:string)=>{const m=/^(\d{1,2}):([0-5]\d) (AM|PM)$/.exec(s);if(!m||Number(m[1])<1||Number(m[1])>12)return refuse('page-unrecognized','time');return String(Number(m[1])%12+(m[3]==='PM'?12:0)).padStart(2,'0')+':'+m[2];};
const message=(texts:readonly string[],re:RegExp)=>{const a=texts.filter(x=>re.test(x));if(a.length!==1)return refuse('page-unrecognized','aria');return a[0]!.match(re)!;};
const info=(texts:readonly string[])=>{
 const origin=message(texts,/^Origin .+ \(([A-Z]{3})\)$/)[1]!,destination=message(texts,/^Destination .+ \(([A-Z]{3})\)$/)[1]!;
 const departureTime=clock(message(texts,/^Departing at (.+)$/)[1]!),arrivalTime=clock(message(texts,/^Arriving at (.+)$/)[1]!);
 return {origin,destination,departureTime,arrivalTime,durationMinutes:minutes(message(texts,/^Duration (.+)$/)[1]!)};
};
/** The outbound Select button as read: `ready`, or which check says it is not ready yet. */
export function unitedSelectReady(button:Pick<ReadRow,'visible'|'props'>):'ready'|'button-disabled'|'button-hidden' {
 return button.props?.disabled===true?'button-disabled':button.visible!==true?'button-hidden':'ready';
}
/** The guarded Select click: `acted`, a check before the click that stopped it (nothing was
 * clicked, so the flow may look again: `click-<label>`), or `uncertain` (never clicked again). */
export function unitedSelectClick(result:{acted:boolean;label:string|null}):'acted'|'click-target'|'click-visible'|'click-enabled'|'uncertain' {
 if(result.acted)return 'acted';
 return result.label==='target'||result.label==='visible'||result.label==='enabled'?`click-${result.label}`:'uncertain';
}
/** The page shows United's alert that it could not complete the request (seen live, so-int5). */
export const unitedUnavailable=(text:string|null|undefined)=>clean(text).includes("We're sorry, but united.com was unable to complete your request. Please try again later.");
/** Which select check refused, closed and value-free; its own step, so the call budget never drops it. */
export const unitedSelectTrace=(check:string)=>flightTrace('search','united-select-check','point',{source:'united',cause:check});
/** Exactly one match, else the same closed selector diagnostics as before. */
function one(found:{count:number;rows:ReadRow[]},site:UnitedSelectorSite,family?:{rows:ReadRow[]}):ReadRow {
 if(found.count===1)return found.rows[0]!;
 let label:UnitedParserFailure=`row-${site}-missing`;
 if(found.count>1)label=`row-${site}-multiple-visible-${count(visibleRows(found.rows).length)}`;
 else if(family&&(site==='summary'||site==='stops'))label=`row-${site}-missing-family-${count(family.rows.length)}-visible-${count(visibleRows(family.rows).length)}` as UnitedParserFailure;
 return refuse('page-unrecognized',label);
}
const texts=(rows:readonly ReadRow[])=>rows.map(r=>clean(r.text));

/** A column code with its public name, as one trace word; digits are masked, so never an amount. */
export const unitedCodeWords=(code:string,name:string)=>`${code.toLowerCase()}.${labelWord(clean(name).replace(/\d/g,'n'),40)}`.slice(0,64);

/** The fare codes a panel shows, as trace counts: each with its place. */
export const unitedCodesSeen=(codes:readonly string[]):Record<string,number>=>({groups:codes.length,...Object.fromEntries(codes.slice(0,8).map((code,i)=>[`seen.${labelWord(code,58)}`,i+1]))});

interface ParsedRow {row:UnitedPageRow;node:string;cells:{code:string;node:string;state:UnitedColumn['state']}[]}

/** The results page of one search tab. Rows are addressed by the keys this page
 * itself built from the last full read, never by anything the caller supplies. */
export class UnitedResultsPage {
 private rows=new Map<string,string>();
 constructor(private readonly tab:UnitedTab){}

 async observe(action:UnitedPageAction,input:UnitedPageInput):Promise<UnitedPageObservation>{
  try{
   const q={...input.query,returnDate:input.query.returnDate??null},oneWay=q.returnDate===null;
   if(oneWay&&(input.phase!=='outbound'||q.outboundFlight!=null||q.outboundFare!=null))return {state:'error',reason:'query-mismatch'};
   if(oneWay&&(action==='select'||action==='acknowledge-basic'))return {state:'error',reason:'selection-unavailable'};
   const capture=action==='capture-details'||action==='capture-fares';
   // The transport guard checks this bound too; the wait below is always bounded.
   if(capture&&(typeof input.waitMs!=='number'||!Number.isInteger(input.waitMs)||input.waitMs<1||input.waitMs>10000))return {state:'error',reason:'invalid-response'};
   const end=Date.now()+(input.waitMs??0);
   if(!await this.addressMatches(input))return {state:'error',reason:'query-mismatch'};
   if(action==='state'||action==='show-all-results')return await this.list(action,input);
   const target=await this.target(input);
   const details=action==='open-details'||action==='read-details'||action==='capture-details';
   const cell=details?undefined:await this.fareCell(target,input);
   const read=()=>details?this.readDetails(target):this.fares(capture?'read-fares':action,target,cell!.cell,input);
   if(!capture)return action==='open-details'?await this.openDetails(target):action==='open-fares'?await this.openFares(cell!):await read();
   // Opens the panel once and observes it until it is complete, the allowance
   // ends or the row leaves the page. The click is never repeated.
   const opened=details?await this.openDetails(target):await this.openFares(cell!);
   if(opened.state!=='acted')return opened.state==='error'?opened:{state:'error',reason:'page-unrecognized',parserFailure:'unknown'};
   for(;;){
    if(this.tab.aborted)return {state:'error',reason:'query-mismatch'};
    const result=await read();
    if(result.state!=='waiting')return result;
    if(Date.now()>=end)return {state:'error',reason:'timed-out'};
    await new Promise(resolve=>setTimeout(resolve,Math.min(100,Math.max(1,end-Date.now()))));
   }
  }catch(reason){
   if(reason instanceof UnitedStaleError)return action==='state'?{state:'waiting',pending:'results-rows-incomplete'}:{state:'error',reason:'query-mismatch'};
   if(!(reason instanceof Refusal))throw reason;
   const failure=(failures as readonly string[]).includes(reason.reason)?reason.reason:'page-unrecognized';
   return failure==='page-unrecognized'?{state:'error',reason:failure,parserFailure:reason.label}:{state:'error',reason:failure};
  }
 }

 /** The column's public header: the element that its cells name with `aria-describedby`. */
 async columnName(code:string):Promise<string>{
  const [header]=await this.tab.query([{css:`[id="${code}"]`,fields:['text'],limit:1}]);
  return header!.rows[0]?.text??'';
 }

 /** The tab's address carries exactly this query (United drops the trailing zero
  * passenger slot after outbound selection). */
 private async addressMatches(input:UnitedPageInput):Promise<boolean>{
  const q={...input.query,returnDate:input.query.returnDate??null},oneWay=q.returnDate===null;
  const location=await this.tab.location();
  if(!location||location.origin!==unitedOrigin||location.pathname!=='/en/us/fsr/choose-flights')return false;
  const params=location.searchParams;
  for(const [k,v]of Object.entries({f:q.origin,t:q.destination,d:q.depart,...(oneWay?{tt:'1'}:{r:q.returnDate!}),tqp:'R'}))if(params.getAll(k).length!==1||params.get(k)!==v)return false;
  if(oneWay?params.has('r'):params.has('tt')&&(params.getAll('tt').length!==1||params.get('tt')!=='2'))return false;
  const passengers=params.getAll('px');
  return passengers.length===1&&(input.phase==='return'?['1,0,0,0,0,0,0','1,0,0,0,0,0,0,0']:['1,0,0,0,0,0,0,0']).includes(passengers[0]!);
 }

 private async list(action:'state'|'show-all-results',input:UnitedPageInput):Promise<UnitedPageObservation>{
  const q={...input.query,returnDate:input.query.returnDate??null},oneWay=q.returnDate===null;
  const baseDate=input.phase==='return'?q.returnDate!:q.depart;
  const leaves=await readEvery(this.tab,S.leaves,['text','visible']);
  const shown=leaves.filter(r=>r.visible===true).map(r=>clean(r.text));
  // As the incumbent: the copy anywhere in the body's rendered text. On the r2 live
  // page no div/span/p leaf held the whole sentence, while the rendered body did.
  const rendered=await this.tab.read('body',['text'],{text:'rendered',maxText:8192});
  // Seen live (so-int5): United's own alert instead of results. Never waited on or retried.
  if(rendered.rows.some(r=>unitedUnavailable(r.text)))return {state:'error',reason:'provider-unavailable'};
  if(shown.some(t=>t.includes('Loading results...')))return {state:'waiting',pending:'results-loading'};
  const [heading,locale,mode,modeOption,from,to,nearby,rowNodes]=await this.tab.query([
   {css:S.heading,fields:['text']},
   {css:S.locale,fields:['attributes'],attributes:['aria-label']},
   {css:S.travelType,fields:['props'],props:['value'],limit:1},
   {css:S.travelType+' option:checked',fields:['text'],limit:1},
   {css:S.from,fields:['props'],props:['value'],limit:1},
   {css:S.to,fields:['props'],props:['value'],limit:1},
   {css:S.nearby,fields:['text','visible']},
   {css:S.row,fields:['node','visible']},
  ]) as [import('./page.js').QueryResult,import('./page.js').QueryResult,import('./page.js').QueryResult,import('./page.js').QueryResult,import('./page.js').QueryResult,import('./page.js').QueryResult,import('./page.js').QueryResult,import('./page.js').QueryResult];
  const headings=texts(heading.rows).filter(t=>/^(Depart|Return) on:/i.test(t));
  const expected=`${input.phase==='return'?'Return':'Depart'} on: ${fullMonths[Number(baseDate.slice(5,7))-1]} ${Number(baseDate.slice(8,10))}`;
  if(headings.length!==1||headings[0]!.toLowerCase()!==expected.toLowerCase())return {state:'error',reason:'query-mismatch'};
  const copy=oneWay?'Fares are for the entire one-way trip, per person.':'All fares shown are the total price roundtrip, per person.';
  if(!rendered.rows.some(r=>clean(r.text).includes(copy)))return {state:'error',reason:'page-unrecognized',parserFailure:'fare-copy'};
  if(!locale.rows.some(r=>clean(attr(r,'aria-label'))==='Currently in English United States $ enter to change'))return {state:'error',reason:'page-unrecognized',parserFailure:'locale'};
  if(mode.count<1||mode.rows[0]!.props?.value!=='money'||modeOption.rows[0]?.text!=='Money')return {state:'error',reason:'query-mismatch'};
  if(from.rows[0]?.props?.value!==q.origin||to.rows[0]?.props?.value!==q.destination)return {state:'error',reason:'query-mismatch'};
  const counters=leaves.map(r=>clean(r.text)).filter(t=>/^Displaying \d+ of \d+$/.test(t));
  if(counters.length!==1)return {state:'waiting',pending:counters.length?'results-count-multiple':'results-count-missing'};
  const shownCount=counters[0]!.match(/^Displaying (\d+) of (\d+)$/)!;
  if(Number(shownCount[1])===0&&Number(shownCount[2])===0)return {state:'error',reason:'no-results'};
  const elements=visibleRows(rowNodes.rows);
  if(shownCount[1]!==shownCount[2]){
   const controls=await this.tab.query([{css:S.controls,fields:['node','tag','visible','text','attributes','props'],attributes:['aria-label','aria-disabled'],props:['disabled'],limit:500}]);
   const visibleControls=visibleRows(controls[0]!.rows);
   const label=(r:ReadRow)=>clean(attr(r,'aria-label')||r.text).toLowerCase();
   const partialList=(reveal?:UnitedListDiagnostic['reveal']):UnitedPageResult=>{
    let truncated=false;const bounded=(n:number)=>{if(n>10000){truncated=true;return 10000;}return n;};
    const found:UnitedListDiagnostic['controls']=[];
    for(const button of visibleControls){
     const name=label(button);
     if(!/^(?:show|view|load) (?:more|all)(?: flights| results)?$|^more flights$/.test(name))continue;
     if(found.length===8){truncated=true;break;}
     const category=name.startsWith('show more')?'show-more':name.startsWith('view more')?'view-more':name.startsWith('load more')?'load-more':name.startsWith('show all')?'show-all':name.startsWith('view all')?'view-all':name==='more flights'?'more-flights':'other';
     // The primitives reach no ancestor, so the counter's distance is not measured.
     found.push({label:category,enabled:button.props?.disabled!==true&&attr(button,'aria-disabled')!=='true',counterDepth:5});
    }
    const list:UnitedListDiagnostic={...(reveal?{reveal}:{}),displayed:bounded(Number(shownCount[1])),total:bounded(Number(shownCount[2])),visibleRows:bounded(elements.length),truncated,controls:found};
    list.truncated=truncated;return {state:'error',reason:'results-count-partial',list};
   };
   if(action!=='show-all-results')return partialList();
   const displayed=Number(shownCount[1]),total=Number(shownCount[2]);
   if(total>250)return {state:'error',reason:'results-limit'};
   const buttons=visibleControls.filter(r=>r.tag==='button'&&/^show all(?: flights| results)?$/i.test(clean(attr(r,'aria-label')||r.text)));
   const refusal=(guard:NonNullable<UnitedListDiagnostic['reveal']>['guard'])=>partialList({guard,matchingButtons:Math.min(10000,buttons.length)});
   if(!Number.isSafeInteger(displayed)||!Number.isSafeInteger(total)||displayed<=0||displayed>=total)return refusal('invalid-count');
   if(elements.length!==displayed)return refusal('row-count');
   if(buttons.length!==1)return refusal('button-count');
   if(buttons[0]!.props?.disabled===true||attr(buttons[0]!,'aria-disabled')==='true')return refusal('disabled');
   return await this.tab.click(buttons[0]!.node!)?{state:'acted'}:{state:'error',reason:'incomplete-results'};
  }
  if(Number(shownCount[1])>250)return {state:'error',reason:'results-limit'};
  if(elements.length!==Number(shownCount[1]))return {state:'waiting',pending:'results-rows-incomplete'};
  const nearbyNotices=nearby.rows.filter(n=>n.visible===true&&/^We're showing nearby airports in .{1,160} \(All Airports\) to give you more flexible options within your search\.$/.test(clean(n.text))&&!/[\p{Cc}\p{Cf}]/u.test(n.text??''));
  const parsed=await this.parseRows(elements.map(e=>e.node!),input,nearbyNotices.length===1);
  const rows=parsed.map(p=>p.row);
  if(new Set(rows.map(r=>r.key)).size!==rows.length)return {state:'error',reason:'results-duplicate-rows'};
  this.rows=new Map(parsed.map(p=>[p.row.key,p.node]));
  if(action==='show-all-results')return {state:'acted'};
  return {state:'rows',rows};
 }

 private routeMatches(input:UnitedPageInput,row:{origin:string;destination:string}):boolean{
  const q=input.query;
  return row.origin===(input.phase==='return'?q.destination:q.origin)&&row.destination===(input.phase==='return'?q.origin:q.destination);
 }

 /** Summary rows in page order; the first refusal in page order wins, as before. */
 private async parseRows(nodes:readonly string[],input:UnitedPageInput,nearby:boolean):Promise<ParsedRow[]>{
  const q={...input.query,returnDate:input.query.returnDate??null};
  const baseDate=input.phase==='return'?q.returnDate!:q.depart;
  const first=await this.tab.query(nodes.flatMap(root=>[
   {root,css:S.summary,fields:['node','visible','attributes'],attributes:['role']},
   {root,css:S.summaryFamily,fields:['visible']},
   {root,css:S.cell,fields:['node','visible','attributes'],attributes:['aria-describedby']},
  ] satisfies Query[]));
  const summaries=nodes.map((_,i)=>first[i*3]!.count===1?first[i*3]!.rows[0]!.node!:null);
  const present=summaries.filter((s):s is string=>s!==null);
  const second=await this.tab.query(present.flatMap(root=>[
   {root,css:S.aria,fields:['text']},
   {root,css:S.stops,fields:['node','text','visible','attributes'],attributes:['class']},
   {root,css:S.stopsFamily,fields:['visible']},
   {root,css:S.currentStopPlace,fields:['node']},
   {root,css:S.arrival,fields:['text']},
   {root,css:S.stopSection,fields:['node','visible']},
  ] satisfies Query[]));
  const cellNodes=nodes.map((_,i)=>visibleRows(first[i*3+2]!.rows));
  const sectionOf=(i:number)=>{const k=present.indexOf(summaries[i]!);return k<0?[]:visibleRows(second[k*6+5]!.rows);};
  const third=await this.tab.query(nodes.flatMap((_,i)=>[
   ...cellNodes[i]!.slice(0,8).flatMap(c=>[
    {root:c.node!,css:S.notAvailable,fields:['text','visible']},
    {root:c.node!,css:S.fareButton,fields:['visible','props','attributes'],props:['disabled'],attributes:['aria-disabled']},
   ] satisfies Query[]),
   ...sectionOf(i).length===1?[
    {root:sectionOf(i)[0]!.node!,css:S.bold,fields:['text','visible']},
    {root:sectionOf(i)[0]!.node!,css:S.aria,fields:['text']},
   ] satisfies Query[]:[],
  ]));
  let t=0;
  return nodes.map((node,i)=>{
   const summaryFound=first[i*3]!,family=first[i*3+1]!;
   const cellFacts=cellNodes[i]!.slice(0,8).map(()=>{const r={markers:third[t]!,buttons:third[t+1]!};t+=2;return r;});
   const sections=sectionOf(i),sectionFacts=sections.length===1?{airports:third[t]!,durations:third[t+1]!}:null;if(sectionFacts)t+=2;
   const summary=one(summaryFound,'summary',family);
   const k=present.indexOf(summary.node!),[aria,stopsFound,stopsFamily,currentPlace,arrivalNodes]=second.slice(k*6,k*6+5) as [import('./page.js').QueryResult,import('./page.js').QueryResult,import('./page.js').QueryResult,import('./page.js').QueryResult,import('./page.js').QueryResult];
   const messages=texts(aria.rows),data=info(messages);
   // The selector union deduplicates the same native node. Separate labels,
   // including an old and current label together, remain ambiguous.
   const stopNode=one(stopsFound,'stops',stopsFamily);
   const currentStop=(attr(stopNode,'class')??'').includes(S.currentStopClass);
   if(currentStop&&(attr(summary,'role')!=='gridcell'||!currentPlace.rows.some(r=>r.node===stopNode.node)||stopNode.visible!==true))return refuse('page-unrecognized','stops');
   const stopText=clean(stopNode.text);
   const stops=stopText===(currentStop?'Nonstop':'NONSTOP')?0:(currentStop?/^[1-3] stops?$/:/^[1-3] STOPS?$/).test(stopText)?Number(stopText[0]):refuse('page-unrecognized','stops');
   if(data.origin===data.destination||data.durationMinutes<=0||!this.routeMatches(input,data)&&!nearby)return refuse('query-mismatch');
   const arrivals=texts(arrivalNodes.rows).filter(Boolean);
   let arrivalDate=baseDate;
   if(arrivals.length){
    if(arrivals.length!==1)return refuse('date-unrecognized');
    const dates=Array.from({length:9},(_,d)=>civilAdd(baseDate,d-1)).filter(d=>`Arrives ${months[Number(d.slice(5,7))-1]} ${Number(d.slice(8,10))}`===arrivals[0]);
    if(dates.length!==1)return refuse('date-unrecognized');arrivalDate=dates[0]!;
   }
   // Each visible column is one closed fact: exactly one enabled fare button,
   // exactly one "Not available" marker and no button, or neither.
   const cells=cellNodes[i]!;
   const unsupported=(label:string)=>{flightTrace('search','united-unsupported-products','point',{source:'united',cause:`parse.${label}`,counts:{cells:cells.length}});return refuse('unsupported-products');};
   if(cells.length>8)return unsupported('cells-over-8');
   const columns=cells.map((cell,c)=>{
    const code=attr(cell,'aria-describedby')!;
    if(!/^[A-Z][A-Z0-9-]{0,63}$/.test(code))return unsupported('code-shape');
    const unavailable=visibleRows(cellFacts[c]!.markers.rows),buttons=visibleRows(cellFacts[c]!.buttons.rows);
    const state:UnitedColumn['state']=unavailable.length?(unavailable.length===1&&clean(unavailable[0]!.text)==='Not available'&&!buttons.length?'not-available':'malformed'):
     buttons.length===1&&buttons[0]!.props?.disabled!==true&&attr(buttons[0]!,'aria-disabled')!=='true'?'available':'malformed';
    return {code,state,node:cell.node!};
   });
   const flight=messages.find(x=>/^Flight Number /i.test(x))??'';
   // Summary endpoints and times alone can collide for different connections.
   let connections:[string,number][]|undefined;
   if(sections.length){
    if(sections.length!==1||stops===0||!sectionFacts)return refuse('page-unrecognized','connection');
    const airports=texts(visibleRows(sectionFacts.airports.rows));
    const durations=texts(sectionFacts.durations.rows).map(text=>minutes(text,'connection'));
    if(airports.length!==stops||durations.length!==stops||airports.some(a=>!/^[A-Z]{3}$/.test(a))||durations.some(n=>n<=0))return refuse('page-unrecognized','connection');
    connections=airports.map((airport,a)=>[airport,durations[a]!]);
   }
   const key=JSON.stringify([data.origin,data.destination,data.departureTime,data.arrivalTime,arrivalDate,data.durationMinutes,stops,flight,cells.map(c=>attr(c,'aria-describedby')!).sort(),...(connections?[connections]:[])]);
   return {row:{...data,arrivalDate,stops,columns:columns.map(({code,state})=>({code,state})),key},node,cells:columns};
  });
 }

 /** The caller's row, re-read on its own node: it must still carry the same key. */
 private async target(input:UnitedPageInput):Promise<ParsedRow>{
  const node=input.key===undefined?undefined:this.rows.get(input.key);
  if(!node)return refuse('query-mismatch');
  const [row]=await this.parseRows([node],input,true);
  if(row!.row.key!==input.key||!this.routeMatches(input,row!.row))return refuse('query-mismatch');
  return row!;
 }

 /** One click on the single node a path below `root` finds, after the same
  * checks local code decided on, all in one injection. */
 private async guardedClick(root:string,css:string,checks:{expanded?:string|null;mark:string}):Promise<boolean>{
  return (await this.guardedClickResult(root,css,checks)).acted;
 }
 /** The guarded click with the label of the check that stopped it, if one did. */
 private async guardedClickResult(root:string,css:string,checks:{expanded?:string|null;mark:string}):Promise<{acted:boolean;label:string|null}>{
  const steps:BatchStep[]=[
   {op:'find',path:[{css}],root,into:'t'},
   {op:'expect',reg:'t',label:'target',count:1},
   {op:'expect',reg:'t',label:'visible',visible:true},
   {op:'expect',reg:'t',label:'enabled',prop:{name:'disabled',equals:false}},
   ...checks.expanded===undefined?[]:[{op:'expect',reg:'t',label:'expanded',attr:checks.expanded===null?{name:'aria-expanded',present:false}:{name:'aria-expanded',equals:checks.expanded}} satisfies BatchStep],
   {op:'mark.set',name:checks.mark,reg:'t'},
   {op:'act',reg:'t',action:{kind:'click'}},
  ];
  return await this.tab.act(steps);
 }

 private async openDetails(target:ParsedRow):Promise<UnitedPageObservation>{
  const [button]=await this.tab.query([{root:target.node,css:S.details,fields:['visible','attributes','props'],attributes:['aria-expanded'],props:['disabled']}]);
  const found=one(button!,'details-button');
  if(found.visible!==true||found.props?.disabled===true)return {state:'error',reason:'page-unrecognized',parserFailure:'unknown'};
  const expanded=attr(found,'aria-expanded');
  if(expanded!=='true'&&!await this.guardedClick(target.node,S.details,{expanded,mark:'details'}))return refuse('query-mismatch');
  return {state:'acted'};
 }

 private async readDetails(target:ParsedRow):Promise<UnitedPageObservation>{
  const [button,list]=await this.tab.query([
   {root:target.node,css:S.details,fields:['visible','attributes','props'],attributes:['aria-expanded'],props:['disabled']},
   {root:target.node,css:S.segments,fields:['node'],limit:1},
  ]);
  const found=one(button!,'details-button');
  if(found.visible!==true||found.props?.disabled===true)return {state:'error',reason:'page-unrecognized',parserFailure:'unknown'};
  if(attr(found,'aria-expanded')!=='true'||!list!.count)return {state:'waiting'};
  const [children]=await this.tab.query([{root:list!.rows[0]!.node!,css:':scope > *',fields:['node']}]);
  if(children!.count!==target.row.stops+1||children!.count>4)return {state:'error',reason:'page-unrecognized',parserFailure:'unknown'};
  const blocks=await this.tab.query(children!.rows.flatMap(child=>[
   {root:child.node!,css:S.segmentInfo,fields:['node','visible']},
   {root:child.node!,css:S.aria,fields:['text']},
  ] satisfies Query[]));
  const blockNodes=children!.rows.map((_,i)=>one(blocks[i*2]!,'segment'));
  const inner=await this.tab.query(blockNodes.flatMap(block=>[
   {root:block.node!,css:S.aria,fields:['text']},
   {root:block.node!,css:S.advisories,fields:['text'],limit:1},
   {root:block.node!,css:S.operator,fields:['text'],limit:1},
  ] satisfies Query[]));
  const segments:UnitedSegment[]=children!.rows.map((_,i)=>{
   const messages=texts(inner[i*3]!.rows),data=info(messages);
   const f=message(messages,/^Flight number ([A-Z0-9]{2}) (\d{1,4})\. Aircraft .+$/i);
   const connections=texts(blocks[i*2+1]!.rows).filter(x=>x.startsWith('Connection: '));
   if(connections.length!==(i?1:0))return refuse('page-unrecognized','connection');
   const advisory=clean(inner[i*3+1]!.rows[0]?.text);
   const days=Array.from(advisory.matchAll(/([+-]\d+) days? arrival/g));
   if(days.length>1||/days? departure/.test(advisory)||/days? arrival/.test(advisory)&&days.length!==1)return refuse('date-unrecognized');
   const arrivalDayOffset=days.length?Number(days[0]![1]):0;
   if(arrivalDayOffset< -1||arrivalDayOffset>3)return refuse('date-unrecognized');
   const operator=inner[i*3+2]!.rows[0];
   const operatingAirline=operator?clean(operator.text).replace(/^Operated by /,''):null;
   if(operatingAirline!==null&&(!operatingAirline||operatingAirline.length>160))return refuse('page-unrecognized');
   return {...data,arrivalDayOffset,connectionMinutes:i?minutes(connections[0]!.slice('Connection: '.length),'connection'):null,flightNumber:(f[1]!+f[2]!).toUpperCase(),operatingAirline};
  });
  return {state:'details',segments};
 }

 /** The caller names the native column; it must be one available column of this row. */
 private async fareCell(target:ParsedRow,input:UnitedPageInput):Promise<{row:ParsedRow;cell:string;button:ReadRow}>{
  const column=input.column;
  if(!column||!target.row.columns.some(c=>c.code===column&&c.state==='available'))return refuse('fare-unrecognized');
  const cells=target.cells.filter(c=>c.code===column);
  if(cells.length!==1)return refuse('fare-unrecognized');
  const [buttons]=await this.tab.query([{root:cells[0]!.node,css:S.fareButton,fields:['visible','attributes','props'],attributes:['aria-expanded'],props:['disabled']}]);
  const shown=visibleRows(buttons!.rows);
  if(shown.length!==1||shown[0]!.props?.disabled===true)return refuse('fare-unrecognized');
  return {row:target,cell:cells[0]!.node,button:shown[0]!};
 }

 private async openFares(cell:{cell:string;button:ReadRow}):Promise<UnitedPageObservation>{
  const expanded=attr(cell.button,'aria-expanded');
  if(expanded!=='true'&&!await this.guardedClick(cell.cell,S.fareButton,{expanded,mark:'fares'}))return refuse('query-mismatch');
  return {state:'acted'};
 }

 /** The fare codes the row's panel shows now, in order; null unless this column's button says it is open. Reads only. */
 async openFareCodes(input:UnitedPageInput):Promise<string[]|null>{
  const target=await this.target(input),{button}=await this.fareCell(target,input);
  if(attr(button,'aria-expanded')!=='true')return null;
  const [groups]=await this.tab.query([{root:target.node,css:S.group,fields:['visible','attributes'],attributes:['aria-labelledby']}]);
  return visibleRows(groups!.rows).map(g=>attr(g,'aria-labelledby')!.slice('fare-option-label-'.length));
 }

 private async fares(action:UnitedPageAction,target:ParsedRow,cell:string,input:UnitedPageInput):Promise<UnitedPageObservation>{
  // The panel is complete only when it shows exactly the caller's expected groups.
  const expectedGroups:string[]=input.groups??[];if(!expectedGroups.length)return refuse('fare-unrecognized');
  const [buttonRows,groupRows]=await this.tab.query([
   {root:cell,css:S.fareButton,fields:['visible','attributes','props'],attributes:['aria-expanded'],props:['disabled']},
   {root:target.node,css:S.group,fields:['node','visible','attributes'],attributes:['aria-labelledby']},
  ]);
  const button=visibleRows(buttonRows!.rows);
  if(button.length!==1||button[0]!.props?.disabled===true)return refuse('fare-unrecognized');
  const groups=visibleRows(groupRows!.rows);
  if(attr(button[0]!,'aria-expanded')!=='true'||!groups.length)return {state:'waiting'};
  const keys=groups.map(g=>attr(g,'aria-labelledby')!.slice('fare-option-label-'.length));
  if(keys.length!==expectedGroups.length||new Set(keys).size!==keys.length||keys.some(k=>!expectedGroups.includes(k)))return {state:'waiting'};
  const facts=await this.tab.query(groups.flatMap(g=>[
   {root:g.node!,css:S.price,fields:['text','visible']},
   {root:g.node!,css:':not(:has(*))',fields:['text','visible'],limit:200},
   {root:g.node!,css:S.checkbox,fields:['props'],props:['checked','disabled']},
   {root:g.node!,css:S.select,fields:['visible','props'],props:['disabled']},
  ] satisfies Query[]));
  const fares:UnitedFareGroup[]=groups.map((_,i)=>{
   const amountText=clean(one(facts[i*4]!,'fare-content').text);
   if(!/^\$(?:\d{1,3}(?:,\d{3})*|\d+)(?:\.\d{2})?$/.test(amountText))return refuse('fare-unrecognized');
   const amount=Number(amountText.replace(/[$,]/g,''));if(amount>1000000)return refuse('fare-unrecognized');
   const from=facts[i*4+1]!.rows.some(r=>r.visible===true&&clean(r.text)==='From');
   const boxes=facts[i*4+2]!.rows;if(boxes.length>1)return refuse('fare-unrecognized');
   return {code:keys[i] as UnitedFareGroup['code'],amount,from,acknowledged:boxes.length?boxes[0]!.props?.checked===true:null};
  });
  if(action==='read-fares'||action==='capture-fares')return {state:'fares',groups:fares};
  // One guarded act on the named outbound fare group.
  if(action!=='acknowledge-basic'&&action!=='select'||input.phase!=='outbound'||!input.group)return {state:'error',reason:'selection-unavailable'};
  // The flow read this fare in the panel just before: a panel without it now is still drawing, and
  // nothing was clicked. An unusable Basic checkbox is a fare this code does not recognise.
  const groupIndex=keys.indexOf(input.group);if(groupIndex<0){unitedSelectTrace('group-missing');return action==='select'?{state:'waiting'}:{state:'error',reason:'fare-unrecognized'};}
  const group=groups[groupIndex]!,acknowledged=fares[groupIndex]!.acknowledged;
  if(action==='acknowledge-basic'){
   if(acknowledged!==false){unitedSelectTrace('acknowledge-state');return {state:'error',reason:'fare-unrecognized'};}
   const checkbox=one(facts[groupIndex*4+2]!,'basic-checkbox');
   if(checkbox.props?.disabled===true){unitedSelectTrace('acknowledge-disabled');return {state:'error',reason:'fare-unrecognized'};}
   return await this.tab.act([
    {op:'find',path:[{css:S.checkbox}],root:group.node!,into:'t'},{op:'expect',reg:'t',label:'target',count:1},
    {op:'expect',reg:'t',label:'unchecked',prop:{name:'checked',equals:false}},{op:'expect',reg:'t',label:'enabled',prop:{name:'disabled',equals:false}},
    {op:'mark.set',name:'acknowledge',reg:'t'},{op:'act',reg:'t',action:{kind:'click'}},
   ]).then(r=>{if(r.acted)return {state:'acted'} as const;unitedSelectTrace('acknowledge-click');return refuse('fare-unrecognized');});
  }
  // An unacknowledged fare is never selected.
  if(acknowledged===false){unitedSelectTrace('unacknowledged');return {state:'error',reason:'fare-unrecognized'};}
  const select=one(facts[groupIndex*4+3]!,'select-button');
  // Live so-int2: the select refused right after the panel was read. A Select button not ready yet
  // (disabled, hidden, or not there for the guarded click) is `waiting`: the flow looks again for a
  // short while. Only a click that acted is `acted`; it is never repeated.
  const ready=unitedSelectReady(select);
  if(ready!=='ready'){unitedSelectTrace(ready);return {state:'waiting'};}
  const clicked=unitedSelectClick(await this.guardedClickResult(group.node!,S.select,{mark:'select'}));
  if(clicked!=='acted')unitedSelectTrace(clicked);
  return clicked==='acted'?{state:'acted'}:clicked==='uncertain'?{state:'error',reason:'page-unrecognized'}:{state:'waiting'};
 }

}
