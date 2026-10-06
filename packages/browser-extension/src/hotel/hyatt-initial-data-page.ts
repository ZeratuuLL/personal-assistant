import type {FlightPropAmount,FlightPropScalar,FlightPropsCounters,FlightPropsPageResult,FlightPropsProjection,FlightPropsStatus,FlightPropsSummary,FlightPublicPage,FlightPublicRefusal} from './hyatt-initial-data-protocol.js';

// Serialized alone in ISOLATED: JSON parsing only; never execute inline code.
export function flightPropsPage(href:string):FlightPropsPageResult {
 const original=document,encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true});
 const fresh=():FlightPropsCounters=>({scripts:0,flightScripts:0,channel1Scripts:0,metadataScripts:0,skippedScripts:0,inputBytes:0,rows:0,nodes:0,candidates:0,unresolvedReferences:0,totalSummaries:0,cappedSummaries:0,cappedTaxes:0});
 const counters=fresh(),current=()=>document===original&&location.origin==='https://www.hyatt.com'&&location.href===href&&['interactive','complete'].includes(document.readyState);
 const changed=():FlightPropsPageResult=>({state:'context-changed',status:'context-changed',counters:fresh(),props:null});
 // Only a missing initial-data candidate triggers these same-invocation facts.
 // No body/attribute text is exported, and no form values or account region is read.
 function publicPage():FlightPublicPage {
  let navigationStatus:number|null=null;
  try{const entries=performance.getEntriesByType('navigation');if(entries.length===1){const entry=entries[0] as PerformanceNavigationTiming;if(entry.entryType==='navigation'&&entry.name===href&&Number.isInteger(entry.responseStatus)&&entry.responseStatus>=100&&entry.responseStatus<=599)navigationStatus=entry.responseStatus;}}catch{/* Unsupported or stale navigation metadata is unknown. */}
  const result=(headings:FlightPublicPage['headings']):FlightPublicPage=>({navigationStatus,headings});
  const bounded={},privateText=/[\p{Cc}<>]|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|\d{7,}|account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?(?:in|out)|log[\s_-]?(?:in|out)|register|enroll|member|loyalty|worldofhyatt|confirmation|reservation|payment|receipt|checkout|recent|history|saved/iu;
  const excluded=new Set(['FORM','NAV','FOOTER','SCRIPT','STYLE','TEMPLATE','NOSCRIPT','IFRAME','INPUT','SELECT','TEXTAREA','BUTTON']);
  const allowed=(element:Element):boolean=>{
   let ancestor:Element|null=element,depth=0;
   while(ancestor){if(++depth>64)throw bounded;if(excluded.has(ancestor.tagName)||ancestor.getAttribute('role')==='form')return false;
    for(const key of ['class','id','name','role','data-testid','aria-label','autocomplete']){const value=ancestor.getAttribute(key);if(value!==null){if(value.length>512)throw bounded;if(privateText.test(value))return false;}}
    const style=getComputedStyle(ancestor);if(ancestor.hasAttribute('hidden')||ancestor.getAttribute('aria-hidden')==='true'||style.display==='none'||['hidden','collapse'].includes(style.visibility)||style.opacity==='0')return false;ancestor=ancestor.parentElement;
   }
   return element.getClientRects().length>0;
  };
  try{
   const headings=document.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="alert"]');if(headings.length>32)return result('bounded-out');
   const matches=new Set<FlightPublicRefusal>();let totalNodes=0;
   for(const heading of headings){if(!allowed(heading))continue;const pending:Node[]=[heading];let raw='',nodes=0,usable=true;
    while(pending.length){const node=pending.pop()!;if(++nodes>64||++totalNodes>512)throw bounded;
     if(node.nodeType===1&&!allowed(node as Element)){usable=false;break;}
     if(node.nodeType===3){const text=node as Text;if(text.length>512-raw.length)throw bounded;raw+=text.data;}
     for(let child=node.lastChild;child;child=child.previousSibling){if(pending.length>=64)throw bounded;pending.push(child);}
    }
    if(!usable)continue;const text=raw.normalize('NFKC').replace(/\s+/g,' ').trim();if(text.length>240)throw bounded;if(privateText.test(text))continue;
    if(/^(?:access denied|request blocked|forbidden)[.!:]?$/i.test(text))matches.add('access-denied');
    else if(/^(?:verify you are human|security check|checking your browser)[.!:]?$/i.test(text))matches.add('challenge');
    else if(/^(?:too many requests|rate limit)[.!:]?$/i.test(text))matches.add('rate-limited');
   }
   return result(matches.size>1?'conflict':matches.values().next().value??'none');
  }catch(error){return result(error===bounded?'bounded-out':'unavailable');}
 }
 const finish=(status:FlightPropsStatus,props:FlightPropsProjection|null=null):FlightPropsPageResult=>{
  if(!current())return changed();const evidence=status==='not-found'?publicPage():undefined;if(!current())return changed();const result:FlightPropsPageResult={state:'ready',status,counters,props,...(evidence?{publicPage:evidence}:{})};
  if(encoder.encode(JSON.stringify(result)).length>127*1024)return {state:'ready',status:'output-budget',counters,props:null};return result;
 };
 const fail=(status:FlightPropsStatus):never=>{throw status;};
 const rows=new Map<string,unknown>(),models:unknown[]=[];
 const resolve=(initial:unknown):unknown=>{
  if(counters.nodes===100000)fail('node-budget');counters.nodes++;
  let value=initial,steps=0;const seen=new Set<string>();
  while(typeof value==='string'&&value.startsWith('$')&&!value.startsWith('$$')){
   if(!/^\$[0-9a-f]{1,8}$/.test(value)){counters.unresolvedReferences++;return undefined;}
   if(++steps>16)fail('reference-budget');const id=parseInt(value.slice(1),16).toString(16);
   if(seen.has(id)||!rows.has(id)){counters.unresolvedReferences++;return undefined;}seen.add(id);value=rows.get(id);
  }
  return value;
 };
 const own=(value:Record<string,unknown>|undefined,key:string):unknown=>value&&Object.hasOwn(value,key)?value[key]:undefined;
 const object=(value:unknown):Record<string,unknown>|undefined=>{const found=resolve(value);return found!==null&&typeof found==='object'&&!Array.isArray(found)?found as Record<string,unknown>:undefined;};
 const text=(value:unknown,limit=80):string|null=>{const found=resolve(value);if(typeof found!=='string')return null;if(found.length>limit)fail('string-budget');return found;};
 const scalar=(value:unknown,limit=80):FlightPropScalar=>{const found=resolve(value);if(typeof found==='string'){if(found.length>limit)fail('string-budget');return found;}return typeof found==='boolean'||typeof found==='number'&&Number.isFinite(found)?found:null;};
 const amount=(value:unknown):FlightPropAmount=>{const found=resolve(value);if(typeof found==='number')return Number.isFinite(found)?found:null;if(typeof found!=='string')return null;if(found.length>80)fail('string-budget');return /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(found)?found:null;};
 try{
  if(typeof href!=='string'||!current())return changed();
  const scripts=document.scripts;counters.scripts=Math.min(256,scripts.length);if(scripts.length>256)fail('script-budget');const fragments:string[]=[];
  for(let index=0;index<scripts.length;index++){
   const script=scripts[index]!;if(script.hasAttribute('src')){counters.skippedScripts++;continue;}
   const source=script.textContent??'';
   if(!/^\s*(?:self\.__next_f\b|\(self\.__next_f\b)/.test(source)){counters.skippedScripts++;continue;}counters.flightScripts++;
   if(source.length>2*1024*1024)fail('script-bytes');const bytes=encoder.encode(source).length;
   if(bytes>2*1024*1024)fail('script-bytes');const total=counters.inputBytes+bytes;counters.inputBytes=Math.min(4*1024*1024,total);if(total>4*1024*1024)fail('total-bytes');
   const envelope=/^\s*(?:self\.__next_f\.push|\(self\.__next_f=self\.__next_f\|\|\[\]\)\.push)\(([\s\S]*)\)\s*;?\s*$/.exec(source);if(!envelope)fail('parse-incomplete');
   let payload:unknown;try{payload=JSON.parse(envelope![1]!);}catch{fail('parse-incomplete');}
   if(!Array.isArray(payload))fail('parse-incomplete');const channel=payload as unknown[];
   if(channel[0]===0&&channel.length===1||channel[0]===2&&channel.length===2){counters.metadataScripts++;continue;}
   if(channel[0]!==1||channel.length!==2||typeof channel[1]!=='string')fail('parse-incomplete');counters.channel1Scripts++;fragments.push(channel[1] as string);
  }
  const stream=encoder.encode(fragments.join('')),seenIds=new Set<string>();let cursor=0;
  const hex=(separator:number,allowEmpty=false):string=>{const start=cursor;while(cursor<stream.length&&stream[cursor]!==separator){if(cursor-start>=8||!((stream[cursor]!>=48&&stream[cursor]!<=57)||(stream[cursor]!>=97&&stream[cursor]!<=102)))fail('parse-incomplete');cursor++;}if(cursor===stream.length||!allowEmpty&&cursor===start)fail('parse-incomplete');const value=decoder.decode(stream.subarray(start,cursor));cursor++;return value;};
  while(cursor<stream.length){
   if(counters.rows===4096)fail('row-budget');counters.rows++;const idText=hex(58,true),id=idText?parseInt(idText,16).toString(16):null,tag=stream[cursor];if(tag===undefined)fail('parse-incomplete');
   const lengthFramed='TAOoUSsLlGgMmV'.includes(String.fromCharCode(tag!)),typedNewline=!lengthFramed&&(tag!>=65&&tag!<=90||tag===35||tag===114||tag===120);
   if(id===null&&!typedNewline)fail('parse-incomplete');if(id!==null){if(seenIds.has(id))fail('parse-incomplete');seenIds.add(id);}
   if(lengthFramed){cursor++;const length=parseInt(hex(44),16);if(length>stream.length-cursor)fail('parse-incomplete');const body=stream.subarray(cursor,cursor+length);cursor+=length;if(tag===84)rows.set(id!,decoder.decode(body));continue;}
   const end=stream.indexOf(10,cursor);if(end<0)fail('parse-incomplete');if(typedNewline){cursor=end+1;continue;}
   let model:unknown;try{model=JSON.parse(decoder.decode(stream.subarray(cursor,end)));}catch{fail('parse-incomplete');}cursor=end+1;rows.set(id!,model);models.push(model);
  }
  const visited=new WeakSet<object>(),candidates=new WeakSet<object>();let candidate:Record<string,unknown>|undefined;
  const stack=models.map(value=>({value,depth:0}));
  while(stack.length){const next=stack.pop()!;if(next.depth>40)fail('depth-budget');const value=resolve(next.value);if(value===null||typeof value!=='object'||visited.has(value))continue;visited.add(value);
   if(!Array.isArray(value)){
    const record=value as Record<string,unknown>;
    if(['hotelData','searchParams','quickbookModel'].every(key=>Object.hasOwn(record,key))){const data=object(record.hotelData),summaries=resolve(own(data,'hotelSummaries'));if(Array.isArray(summaries)){if(!candidates.has(value)){candidates.add(value);counters.candidates++;if(counters.candidates>1)return finish('ambiguous');candidate=record;}continue;}}
   }
   const keys=Object.keys(value);if(keys.length+stack.length+counters.nodes>100000)fail('node-budget');const entries=keys.map(key=>[key,(value as Record<string,unknown>)[key]] as const);
   for(const [key,item] of entries){if(/profile|member|account|envvars|telemetry/i.test(key))continue;stack.push({value:item,depth:next.depth+1});}
  }
  if(!candidate)return finish('not-found');
  const search=object(candidate.searchParams),quick=object(candidate.quickbookModel),defaults=object(candidate.aiDefaults),data=object(candidate.hotelData)!;
  const rawSummaries=resolve(own(data,'hotelSummaries')) as unknown[];counters.totalSummaries=rawSummaries.length;counters.cappedSummaries=Math.max(0,rawSummaries.length-50);
  const hotelSummaries:FlightPropsSummary[]=rawSummaries.slice(0,50).map(raw=>{
   const summary=object(raw),detail=object(own(summary,'hotelDetail')),rate=object(own(summary,'leadingRate')),fee=object(own(rate,'rateFee')),taxes=resolve(own(rate,'taxes'));
   if(Array.isArray(taxes))counters.cappedTaxes=Math.min(100000,counters.cappedTaxes+Math.max(0,taxes.length-20));
   return {hotelDetail:detail?{spiritCode:text(detail.spiritCode),name:text(detail.name,160),country:text(detail.country),region:text(detail.region),brand:text(detail.brand)}:null,bookabilityStatus:text(own(summary,'bookabilityStatus')),
    leadingRate:rate?{rate:amount(rate.rate),currencyCode:text(rate.currencyCode),points:amount(rate.points),status:text(rate.status),rateAfterTax:amount(rate.rateAfterTax),rateIncludingFeesBeforeTaxes:amount(rate.rateIncludingFeesBeforeTaxes),ratePlanCode:text(rate.ratePlanCode),rateFee:fee?{value:amount(fee.value),transKey:text(fee.transKey)}:null,taxes:Array.isArray(taxes)?taxes.slice(0,20).map(rawTax=>{const tax=object(rawTax);return {taxCode:text(own(tax,'taxCode')),taxAmount:amount(own(tax,'taxAmount'))};}):null}:null};
  });
  const info=resolve(own(data,'responseInfo')),responseInfo=typeof info==='string'&&['hotelBeyondInitialRadius','qualifiedRateUnavailable','exceedsNormalLOS'].includes(info)?info as FlightPropsProjection['hotelData']['responseInfo']:null;
  const props:FlightPropsProjection={
   searchParams:{checkinDate:scalar(own(search,'checkinDate')),checkoutDate:scalar(own(search,'checkoutDate')),rooms:scalar(own(search,'rooms')),adults:scalar(own(search,'adults')),kids:scalar(own(search,'kids')),currency:scalar(own(search,'currency')),usePoints:scalar(own(search,'usePoints')),rateFilter:scalar(own(search,'rateFilter'))},
   quickbookModel:{searchQuery:scalar(own(quick,'searchQuery'),200),fromDateString:scalar(own(quick,'fromDateString')),toDateString:scalar(own(quick,'toDateString')),adultsPerRoom:scalar(own(quick,'adultsPerRoom')),rooms:scalar(own(quick,'rooms')),children:scalar(own(quick,'children')),isUsingPoints:scalar(own(quick,'isUsingPoints')),isAccessible:scalar(own(quick,'isAccessible')),spiritCode:scalar(own(quick,'spiritCode'))},
   destination:text(candidate.destination,200),locale:text(candidate.locale),lengthOfStay:scalar(candidate.lengthOfStay),isDatedSearch:scalar(candidate.isDatedSearch),aiDefaults:{currencyCode:scalar(own(defaults,'currencyCode')),defaultCostRateType:scalar(own(defaults,'defaultCostRateType')),isSearchingWithPoints:scalar(own(defaults,'isSearchingWithPoints'))},hotelData:{hotelSummaries,responseInfo,responseInfoUnknown:info!==undefined&&info!==null&&responseInfo===null}};
  return finish('captured',props);
 }catch(error){const status:FlightPropsStatus=typeof error==='string'&&['parse-incomplete','script-budget','script-bytes','total-bytes','row-budget','node-budget','depth-budget','reference-budget','string-budget','output-budget'].includes(error)?error as FlightPropsStatus:'parse-incomplete';return finish(status);}
}
