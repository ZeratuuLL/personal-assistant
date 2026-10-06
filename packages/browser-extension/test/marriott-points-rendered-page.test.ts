import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {buildSync} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {JSDOM} from 'jsdom';
import {buildMarriottPointsUrl} from '../src/hotel/marriott-points-url.js';
import {marriottPublicPriceUrlsEquivalent} from '../src/hotel/marriott-price-url-change.js';
import type {MarriottPublicQuery} from '../src/hotel/marriott-public-query.js';

const q:MarriottPublicQuery={destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2},pointsHref=buildMarriottPointsUrl(q)!;
const bundle=buildSync({entryPoints:[fileURLToPath(new URL('../src/hotel/marriott-points-rendered-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',globalName:'kernel',logLevel:'silent'}),outer=vm.createContext({});
vm.runInContext(bundle.outputFiles[0]!.text,outer);const source=vm.runInContext('kernel.marriottPointsRenderedPage.toString()',outer) as string;assert.doesNotMatch(source,/__name|kernel\./);
const html=`<input id="search-destination" name="destinationAddress.destination" type="text" aria-label="Destination" value="Miami, FL, USA">
 <button type="button">CHECK IN Mon, Nov 23</button><button type="button">CHECK OUT Thu, Nov 26</button><button id="rooms_and_guests_section" type="button">1 Room, 2 Guests</button>
 <main><article><button>JW Marriott Miami</button><a href="/search/availabilityCalendar.mi?propertyCode=MIAJW">From 60,000 Points / Night</a></article></main>`;
const plain=(value:unknown)=>JSON.parse(JSON.stringify(value));
function page(url:string){
 const dom=new JSDOM(html,{url,runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;
 Object.defineProperty(w.document,'readyState',{get:()=>'complete'});Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});
 const fn=vm.runInContext('('+source+')',dom.getInternalVMContext());
 return {w,read:(pinned:string,mode:'hints'|'evidence'='evidence',query=q)=>plain(fn(pinned,query,mode))};
}
const at=(href:string,key:string,value:string|null)=>{const u=new URL(href);if(value===null)u.searchParams.delete(key);else u.searchParams.set(key,value);return u.href;};

test('a presentation-only rewrite of the pinned points URL keeps the same document readable',()=>{
 for(const rewritten of [pointsHref+'#/0/',pointsHref+'&deviceType=desktop-web',pointsHref+'&view=list',pointsHref+'&deviceType=desktop-web&view=list#/0/']){
  const p=page(pointsHref);
  try{
   p.w.history.replaceState(null,'',rewritten);
   const value=p.read(pointsHref);assert.equal(value.state,'read',rewritten);
   assert.deepEqual([value.evidence.destination,value.evidence.checkIn,value.evidence.checkOut,value.evidence.guests],['equal','equal','equal','equal']);
   assert.deepEqual(value.evidence.candidates,[{name:'JW Marriott Miami',tokens:['from',60000,'points','/','night']}]);
   assert.equal(p.read(pointsHref,'hints').state,'sampled');
  }finally{p.w.close();}
 }
});
test('any semantic change to the pinned points URL is a changed context in both modes',()=>{
 const drifts=[at(pointsHref,'useRewardsPoints','false'),at(pointsHref,'useRewardsPoints',null),at(pointsHref,'fromDate','11/24/2026'),at(pointsHref,'fromDateDefaultFormat','11/24/2026'),at(pointsHref,'toDate','11/27/2026'),at(pointsHref,'fromToDate_submit','11/27/2026'),
  at(pointsHref,'numAdultsPerRoom','1'),at(pointsHref,'roomCount','2'),at(pointsHref,'lengthOfStay','4'),at(pointsHref,'destinationAddress.destination','Tampa, FL, USA'),pointsHref+'&unknown=x',pointsHref+'&view=map',pointsHref+'&deviceType=mobile',pointsHref+'#/1/',pointsHref.replace('/search/findHotels.mi','/search/other.mi')];
 for(const drift of drifts)for(const mode of ['evidence','hints'] as const){
  const p=page(pointsHref);try{p.w.history.replaceState(null,'',drift);assert.deepEqual(p.read(pointsHref,mode),{state:'context-changed'},drift+' '+mode);}finally{p.w.close();}
 }
 // Header checks still compare the rendered page against the request.
 const p=page(pointsHref);try{const value=p.read(pointsHref,'evidence',{...q,checkIn:'2026-11-24',adults:1});assert.equal(value.evidence.checkIn,'not-equal');assert.equal(value.evidence.guests,'not-equal');}finally{p.w.close();}
});
test('the serialized continuity copy agrees with the shared cash comparator on its corpus',()=>{
 const base=pointsHref+'&opaque=a&opaque=b&encoded=hello+there';
 const variants=[base,base+'&deviceType=desktop-web',base+'&view=list',base+'&deviceType=desktop-web&view=list',base.replace('opaque=a&opaque=b&encoded=hello+there','encoded=hello%20there&opaque=a&opaque=b')+'&view=list'].flatMap(value=>[value,value+'#/0/']);
 const invalid=[base+'&view=map',base+'&deviceType=mobile',base+'&view=list&view=list',...['#','#fragment','#/1/','#/0','#%2F0%2F','#/0/#'].map(fragment=>base+fragment),base.replace('https:','http:'),base.replace('www.marriott.com','foreign.example'),base.replace('/search/findHotels.mi','/account'),base+'&x=%ZZ'];
 const changed=[base+'&unknown=x',base.replace('numAdultsPerRoom=2','numAdultsPerRoom=1'),base.replace('&opaque=b',''),base.replace('opaque=a&opaque=b','opaque=b&opaque=a'),base.replace('useRewardsPoints=true','useRewardsPoints=false')].flatMap(value=>[value,value+'&deviceType=desktop-web&view=list#/0/']);
 const pairs=[...variants.flatMap(before=>variants.map(after=>[before,after])),...[...invalid,...changed].flatMap(current=>[[base,current],[current,base]])];
 for(const [before,after] of pairs){
  const p=page(after!);try{assert.equal(p.read(before!,'hints').state==='sampled',marriottPublicPriceUrlsEquivalent(before,p.w.location.href),before+' -> '+after);}finally{p.w.close();}
 }
 for(const [before,after] of variants.flatMap(before=>variants.map(after=>[before,after])))assert.equal(marriottPublicPriceUrlsEquivalent(before,after),true);
});

test('exact accepted mobile URLs retain continuity without allowing their device value to change',()=>{
 const mobile=pointsHref+'&deviceType=mobile-web',p=page(mobile);
 try{
  assert.equal(p.read(mobile).state,'read');assert.equal(p.read(mobile,'hints').state,'sampled');
  p.w.history.replaceState(null,'',pointsHref+'&deviceType=desktop-web');
  assert.deepEqual(p.read(mobile),{state:'context-changed'});
 }finally{p.w.close();}
});
