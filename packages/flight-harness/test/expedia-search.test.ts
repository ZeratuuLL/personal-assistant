// The ordinary Expedia flight search: capability preflight, the read-only alias
// check, one search through the shared access function, mapping, the existing
// local filters and the rendered result. The access function is a stand-in and
// every offer below is invented. Nothing here reaches Expedia, Keychain, a dialog
// or the device's real profiles, and none of it is evidence that a live Expedia
// search works.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// HOME points into the checkout's ignored .dev folder before any harness module loads.
const sandbox=path.join(path.dirname(fileURLToPath(import.meta.url)),'..','..','..','.dev','test-scratch',`expedia-search-${process.pid}`);
fs.rmSync(sandbox,{recursive:true,force:true});fs.mkdirSync(sandbox,{recursive:true});
process.env.HOME=sandbox;
test.after(()=>fs.rmSync(sandbox,{recursive:true,force:true}));

const {main}=await import('../src/cli.js');
const {createSearchService}=await import('../src/core.js');
const {profiles,ProfileStore}=await import('../src/profile.js');
const {exitCodes,failureReasons}=await import('../src/errors.js');
const {applyFilters,timeWindow}=await import('../src/filters.js');
const {renderResults}=await import('../src/render.js');
const {createExpediaSource}=await import('../src/providers/expedia.js');
const {expediaNonexhaustiveNote}=await import('../src/providers/expedia-map.js');
const {ExpediaAccessError,ExpediaError}=await import('../../expedia/src/index.js');
const {StoreError}=await import('../../expedia/src/credential-store.js');
const {ExpediaPromptError}=await import('../../expedia/src/prompt.js');
type Raw=import('../../expedia/src/types.js').SearchFlightsResponse;
type Offer=import('../../expedia/src/types.js').FlightResult;
type Leg=import('../../expedia/src/types.js').FlightLeg;
type RawSegment=import('../../expedia/src/types.js').FlightSegment;
type SentRequest=import('../../expedia/src/index.js').SearchFlightsRequest;
type Options=import('../../expedia/src/index.js').AccessOptions;
type Access=import('../src/providers/expedia.js').ExpediaAccess;
type Filters=import('../src/filters.js').Filters;
type FlightSearch=import('../src/types.js').FlightSearch;
type SearchResult=import('../src/types.js').SearchResult;

assert.ok(profiles.root.startsWith(sandbox),'These checks must not touch the device profiles.');
profiles.create('expedia','home');

const depart='2099-03-10',back='2099-03-14';
const oneWay:FlightSearch={provider:'expedia',profile:'home',origin:'SEA',destination:'SFO',depart,adults:2,children:0,points:false};
const roundTrip:FlightSearch={...oneWay,returnDate:back};
const argv=['search','--source','expedia','--profile','home','--origin','SEA','--destination','SFO','--depart',depart,'--adults','2'];

// Invented offers in Expedia's documented shape.
const seg=(carrier:string,number:string,from:string,to:string,departs:string,arrives:string,minutes:number):RawSegment=>
 ({carrier,flight_number:number,departure_airport:from,arrival_airport:to,departure_time:departs,arrival_time:arrives,duration_minutes:minutes});
const leg=(minutes:number,...segments:RawSegment[]):Leg=>
 ({departure:segments[0]!.departure_time,arrival:segments.at(-1)!.arrival_time,duration_minutes:minutes,stops:segments.length-1,segments});
const offer=(id:string,cabin:string,perPerson:number,outbound:Leg,returning?:Leg,baggage=false):Offer=>({
 offer_id:id,airline:{code:'ZZ',name:'Synthetic Air'},cabin_class:cabin,
 price:{amount_total:perPerson*2,amount_per_person:perPerson,currency:'USD',taxes_included:true},
 outbound,...(returning?{return:returning}:{}),
 deeplink_url:`https://www.expedia.com/synthetic-offer/${id}`,baggage_included:baggage,seat_selection_included:false});
const response=(results:Offer[],returnDate?:string):Raw=>({
 request_id:'synthetic-request',trace_id:'synthetic-trace',cached:false,cache_ttl_seconds:0,
 origin:{code:'SEA',label:'Synthetic origin'},destination:{code:'SFO',label:'Synthetic destination'},
 departure_date:depart,...(returnDate?{return_date:returnDate}:{}),
 party:{adults:2,children:0,infants_lap:0,infants_seat:0},currency:'USD',result_count:results.length,warnings:[],results});
// Three nonstop offers, deliberately not in price or departure order, with the three accepted time forms.
const threeOffers=()=>response([
 offer('a','ECONOMY',300,leg(130,seg('ZZ','ZZ9001','SEA','SFO','2099-03-10T09:00:00.000-08:00','2099-03-10T11:10:00.000-08:00',130))),
 offer('b','ECONOMY',200,leg(130,seg('ZZ','ZZ9002','SEA','SFO','2099-03-10T12:00:00-08:00','2099-03-10T14:10:00-08:00',130))),
 offer('c','ECONOMY',200,leg(130,seg('ZZ','ZZ9003','SEA','SFO','2099-03-10T07:00-08:00','2099-03-10T09:10-08:00',130))),
]);
const numbers=(result:SearchResult)=>result.outbound.map(option=>option.segments[0]!.flightNumber);

// The stand-in for the shared access functions. Only the search may be called.
function access(answer:(request:SentRequest,options:Options)=>Promise<Raw>|Raw) {
 const calls:{profile:string;request:SentRequest;signal:AbortSignal}[]=[];
 const functions:Access={
  checkAccess:async()=>{throw Error('A search must not run the connection check');},
  enrollContact:async()=>{throw Error('A search must never enroll a contact');},
  searchFlights:async(profile,request,options)=>{calls.push({profile,request,signal:options.signal});return answer(request,options);},
 };
 const source=createExpediaSource(functions);
 return {calls,source,search:createSearchService(profiles,()=>source)};
}

// The private records written since the last call.
interface Saved {
 file:string;text:string;tool:string;operation:string;profile:string;status:string;stages:{stage:string}[];
 comparisons:{kind:string;verdict:string;returned?:number;shown?:number;matched?:number;unmatched?:number}[];
}
const runs=path.join(sandbox,'Library','Application Support','Personal Assistant','runs','expedia');
const seen=new Set<string>();
function drain():Saved[] {
 if(!fs.existsSync(runs))return [];
 return fs.readdirSync(runs).filter(name=>!seen.has(name)).sort().map(name=>{
  seen.add(name);
  const file=path.join(runs,name,'record.json'),text=fs.readFileSync(file,'utf8');
  return {...JSON.parse(text) as Omit<Saved,'file'|'text'>,file,text};
 });
}
function onlyRecord():Saved {const fresh=drain();assert.equal(fresh.length,1);return fresh[0]!;}
const verdicts=(saved:Saved)=>saved.comparisons.map(({kind,verdict,returned,shown,matched,unmatched})=>({kind,verdict,returned,shown,matched,unmatched}));

async function run(args:string[],search:ReturnType<typeof createSearchService>):Promise<{code:number;out:string[];err:string[]}> {
 const out:string[]=[],err:string[]=[],log=console.log,error=console.error;
 console.log=(...values:unknown[])=>out.push(values.join(' '));console.error=(...values:unknown[])=>err.push(values.join(' '));
 try{return {code:await main(args,search),out,err};}finally{console.log=log;console.error=error;}
}

test('unsupported restrictions are refused by name before the alias, the access functions or any record',async()=>{
 drain();
 const touched:string[]=[];
 const store=new class extends ProfileStore {override require():string{touched.push('profile');throw Error('The profile must not be consulted');}}(path.join(sandbox,'unused-profiles'));
 const {calls,source}=access(()=>{throw Error('Expedia must not be searched');});
 const search=createSearchService(store,()=>source);
 const cases:[Partial<FlightSearch>,Filters,string][]=[
  [{points:true},{},'EXPEDIA_UNSUPPORTED'],
  [{children:1},{},'EXPEDIA_UNSUPPORTED'],
  [{},{maxPoints:1},'EXPEDIA_UNSUPPORTED'],
  [{},{product:{op:'>=',value:'Main'}},'EXPEDIA_UNSUPPORTED'],
  [{},{product:{op:'=',value:'Saver'}},'EXPEDIA_UNSUPPORTED'],
  [{},{airlines:['AS']},'OPERATING_AIRLINE_FILTER_UNAVAILABLE'],
 ];
 for(const [change,filters,code] of cases)for(const refresh of [false,true])
  await assert.rejects(search({...oneWay,...change},{filters,refresh}),{code},JSON.stringify([change,filters,refresh]));
 // The command line reports the same refusals instead of an empty list.
 const refused:[string[],number][]=[
  [['--children','1'],exitCodes.EXPEDIA_UNSUPPORTED],
  [['--points'],exitCodes.EXPEDIA_UNSUPPORTED],
  [['--cabin','>=Main'],exitCodes.EXPEDIA_UNSUPPORTED],
  [['--airlines','AS'],exitCodes.OPERATING_AIRLINE_FILTER_UNAVAILABLE],
 ];
 for(const [extra,code] of refused){
  const result=await run([...argv,...extra],search);
  assert.equal(result.code,code,extra.join(' '));assert.deepEqual(result.out,[]);
  assert.match(result.err.join('\n'),/No search was performed\./);
 }
 // A chosen outbound keeps the existing input check. Expedia has no fare name to choose,
 // so the selection is invalid input, also refused before the alias and the access functions.
 for(const refresh of [false,true])
  await assert.rejects(search({...roundTrip,outboundFlight:'AS725',outboundFare:'Main'},{refresh}),{code:'INVALID_INPUT'});
 const chosen=await run([...argv,'--return',back,'--outbound-flight','AS725','--outbound-fare','Main'],search);
 assert.equal(chosen.code,exitCodes.INVALID_INPUT);assert.deepEqual(chosen.out,[]);
 assert.deepEqual(touched,[]);assert.equal(calls.length,0);assert.deepEqual(drain(),[]);
});

test('a search needs an alias that already exists and never creates one',async()=>{
 drain();
 const root=path.join(sandbox,'empty-profiles');
 const {calls,source}=access(()=>threeOffers());
 await assert.rejects(createSearchService(new ProfileStore(root),()=>source)(oneWay),{code:'PROFILE_NOT_FOUND'});
 assert.equal(calls.length,0);assert.equal(fs.existsSync(root),false);assert.deepEqual(drain(),[]);
});

test('one search is sent with the mapped request, then sorted and filtered locally, with no local cache',async()=>{
 drain();
 const {calls,search}=access((_request,options)=>{
  for(const stage of ['saved-access-verified','content-dispatched','content-returned'] as const)options.onStage?.(stage);
  return threeOffers();
 });
 const result=await search(oneWay);
 assert.equal(calls.length,1);
 assert.equal(calls[0]!.profile,'home');assert.ok(calls[0]!.signal instanceof AbortSignal);assert.equal(calls[0]!.signal.aborted,false);
 assert.deepEqual(calls[0]!.request,{origin:'SEA',destination:'SFO',departure_date:depart,adults:2,limit:25});
 assert.equal(result.query,oneWay);assert.equal(result.coverage,'complete');assert.equal(result.displayLimit,10);
 assert.equal(result.cache,undefined);assert.equal(result.accessRoute,undefined);
 // Price order; the equal prices fall back to the airport-local departure clock.
 assert.deepEqual(numbers(result),['ZZ9003','ZZ9002','ZZ9001']);
 // The source's own time text is kept, offset and seconds included.
 assert.deepEqual(result.outbound.map(option=>option.segments[0]!.departure),['2099-03-10T07:00-08:00','2099-03-10T12:00:00-08:00','2099-03-10T09:00:00.000-08:00']);

 // The private record holds stages, a verdict and counts, and no offer value.
 const saved=onlyRecord();
 assert.deepEqual([saved.tool,saved.operation,saved.profile,saved.status],['flight','search','home','complete']);
 assert.deepEqual(saved.stages.map(entry=>entry.stage),['saved-access-verified','content-dispatched','content-returned']);
 assert.deepEqual(verdicts(saved),[{kind:'flights',verdict:'match',returned:3,shown:3,matched:3,unmatched:0}]);
 assert.doesNotMatch(saved.text,/ZZ900|https|expedia\.com|synthetic|SFO|2099-03-1/);
 assert.equal(fs.statSync(saved.file).mode&0o777,0o600);

 // Every search asks again, with or without refresh, and leaves nothing in the alias folder.
 await search(oneWay,{refresh:true});await search(oneWay,{refresh:false});
 assert.equal(calls.length,3);
 assert.deepEqual(fs.readdirSync(profiles.directory('expedia','home')),['.harness-profile.json']);

 assert.deepEqual(numbers(await search(oneWay,{filters:{sort:'departure'}})),['ZZ9003','ZZ9001','ZZ9002']);
 assert.deepEqual(numbers(await search(oneWay,{filters:{outboundDeparture:timeWindow('08:30-12:30')}})),['ZZ9002','ZZ9001']);
 assert.deepEqual(numbers(await search(oneWay,{filters:{maxCash:250}})),['ZZ9003','ZZ9002']);
 drain();
 const limited=await search(oneWay,{filters:{limit:1}});
 assert.equal(limited.displayLimit,1);assert.equal(limited.outbound.length,3);
 // The record compares the options the result displays.
 assert.deepEqual(verdicts(onlyRecord()),[{kind:'flights',verdict:'match',returned:3,shown:1,matched:1,unmatched:0}]);

 // Supported restrictions reach Expedia through the mapped request and still apply locally.
 const before=calls.length;
 const restricted=await search(oneWay,{filters:{stops:{op:'<=',value:0},product:{op:'=',value:'Main'},sort:'duration',currency:'USD'}});
 assert.deepEqual(calls[before]!.request,{origin:'SEA',destination:'SFO',departure_date:depart,adults:2,limit:25,
  cabin_class:'ECONOMY',filters:{max_stops:0,exclude_basic_economy:true},sort:'DURATION',currency:'USD'});
 assert.equal(restricted.outbound.length,3);
});

test('a search waiting for its code prints only the readiness line, then the same request returns its result',async()=>{
 const {calls,search}=access(async(_request,options)=>{await options.onVerificationReady?.();return threeOffers();});
 const result=await run(argv,search);
 assert.equal(result.code,0);assert.deepEqual(result.err,[]);assert.equal(calls.length,1);
 assert.equal(result.out.length,2);
 assert.equal(result.out[0],"Enter the Expedia verification code for profile 'home' in the dialog on this Mac. This request will resume automatically; press Cancel in the dialog to cancel.");
 const lines=result.out[1]!.split('\n');
 assert.deepEqual(lines.slice(0,8),[
  'Expedia — SEA to SFO',
  `${depart} · 2 adult(s), 0 child(ren) · Cash · Profile: home`,
  'Fetched live for this request.',
  '',
  'Outbound (3 options)',
  '1. ZZ9003 · Nonstop · 2h 10m',
  // The number already starts with the supplied carrier, so nothing is added.
  '   SEA 2099-03-10T07:00-08:00–SFO 2099-03-10T09:10-08:00',
  '   ECONOMY: $200.00 · per person · one-way (reported total for 2 adult(s): $400.00, taxes included, bags not included; extra fees may apply)',
 ]);
 assert.equal(lines[8],'   Book: https://www.expedia.com/synthetic-offer/c');
 assert.doesNotMatch(result.out[1]!,/Return:|Round-trip itineraries|Carrier |Access:/);

 // Without a pending code there is no readiness line.
 const quiet=await run(argv,access(()=>threeOffers()).search);
 assert.equal(quiet.out.length,1);assert.match(quiet.out[0]!,/^Expedia — SEA to SFO\n/);
});

test('a round trip renders as complete itineraries with its return leg, supplied carriers and each fare\'s own link',async()=>{
 drain();
 const out=()=>leg(225,seg('AS','123','SEA','PDX','2099-03-10T08:00:00-08:00','2099-03-10T09:00:00-08:00',60),
  seg('AS','AS 456','PDX','SFO','2099-03-10T10:00:00-08:00','2099-03-10T11:45:00-08:00',105));
 const home=()=>leg(130,seg('UA','789','SFO','SEA','2099-03-14T17:00:00-08:00','2099-03-14T19:10:00-08:00',130));
 // Two offers for the same flights: they merge into one itinerary with two fares.
 const offers=()=>({...response([offer('r1','ECONOMY',200.25,out(),home()),offer('r2','FIRST',600,out(),home(),true)],back),
  cached:true,cached_at:'2099-01-01T00:00:00Z'});
 const {calls,search}=access(()=>offers());
 const result=await search(roundTrip);
 assert.equal(calls[0]!.request.return_date,back);
 assert.deepEqual(renderResults(result).split('\n'),[
  'Expedia — SEA to SFO',
  `${depart}–${back} · 2 adult(s), 0 child(ren) · Cash · Profile: home`,
  'Fetched live for this request.',
  '',
  'Round-trip itineraries (1 options)',
  '1. 123 / AS 456 · 1 stop(s) · 3h 45m',
  '   SEA 2099-03-10T08:00:00-08:00–PDX 2099-03-10T09:00:00-08:00 · Carrier AS',
  '   PDX 2099-03-10T10:00:00-08:00–SFO 2099-03-10T11:45:00-08:00',
  '   Return: 789 · Nonstop · 2h 10m',
  '   SFO 2099-03-14T17:00:00-08:00–SEA 2099-03-14T19:10:00-08:00 · Carrier UA',
  '   ECONOMY: $200.25 · per person · round-trip (reported total for 2 adult(s): $400.50, taxes included, bags not included; extra fees may apply)',
  '   Book: https://www.expedia.com/synthetic-offer/r1',
  '   FIRST: $600.00 · per person · round-trip (reported total for 2 adult(s): $1,200.00, taxes included, checked bag included)',
  '   Book: https://www.expedia.com/synthetic-offer/r2',
  'Note: Expedia returned a cached result from 2099-01-01T00:00:00Z.',
  `Note: ${expediaNonexhaustiveNote}`,
  '',
  `Searched ${result.searchedAt}. Fares may change until ticketed.`,
 ]);
 // Each merged fare is bound to its own returned offer.
 assert.deepEqual(verdicts(onlyRecord()),[{kind:'flights',verdict:'match',returned:2,shown:2,matched:2,unmatched:0}]);
 // The existing return-leg time windows read the kept time text.
 assert.equal((await search(roundTrip,{filters:{returnDeparture:timeWindow('16:00-18:00')}})).outbound.length,1);
 assert.equal((await search(roundTrip,{filters:{returnDeparture:timeWindow('06:00-08:00')}})).outbound.length,0);
});

test('airline results keep their wording, and an empty Expedia filter result names Expedia',async()=>{
 const alaska:SearchResult={query:{provider:'alaska',profile:'home',origin:'SEA',destination:'SFO',depart,returnDate:back,adults:1,children:0,points:false},
  searchedAt:'2099-01-01T00:00:00Z',warnings:[],outbound:[{
   segments:[{marketingAirline:'Alaska',flightNumber:'AS 123',origin:'SEA',destination:'SFO',departure:'8:00 AM',arrival:'10:10 AM'}],
   returnSegments:[{marketingAirline:'Alaska',flightNumber:'AS 456',origin:'SFO',destination:'SEA',departure:'5:00 PM',arrival:'7:10 PM'}],
   duration:'2h 10m',stops:0,
   fares:[{product:'Main',available:true,cash:99,currency:'USD',priceKind:'starting-from',priceBasis:'per-person',priceScope:'round-trip'},{product:'First',available:false}],
  }]};
 assert.deepEqual(renderResults(alaska).split('\n'),[
  'Alaska Airlines — SEA to SFO',
  `${depart}–${back} · 1 adult(s), 0 child(ren) · Cash · Profile: home`,
  '',
  'Initial outbound candidates (1 options)',
  '1. AS 123 · Nonstop · 2h 10m',
  '   SEA 8:00 AM–SFO 10:10 AM',
  '   Example return pairing (not selected): AS 456 · SFO 5:00 PM–SEA 7:10 PM',
  '   Main: from $99.00 · per person · round-trip; First: unavailable',
  '',
  'Searched 2099-01-01T00:00:00Z. Fares may change until ticketed.',
 ]);
 assert.equal(applyFilters(alaska,{maxCash:1}).warnings.at(-1),'No captured options match these local filters. This does not mean the airline has no flights.');

 drain();
 const empty=await access(()=>threeOffers()).search(oneWay,{filters:{maxCash:1}});
 assert.equal(empty.outbound.length,0);
 assert.equal(empty.warnings.at(-1),'No options Expedia returned match these local filters. This does not mean Expedia has no flights.');
 // Nothing shown is nothing verified, not a match.
 assert.deepEqual(verdicts(onlyRecord()).map(entry=>[entry.verdict,entry.shown]),[['unavailable',0]]);
});

test('each failure keeps its own code, the search is never repeated, and the record still closes',async()=>{
 const failures:[unknown,string][]=[
  // A refusal and a quota answer are never read as expired access.
  [new ExpediaError({kind:'refused',endpoint:'flights',status:403}),'EXPEDIA_ACCESS_REFUSED'],
  [new ExpediaError({kind:'rate-limited',endpoint:'flights',status:429}),'EXPEDIA_RATE_LIMITED'],
  [new ExpediaError({kind:'unavailable',endpoint:'flights',status:503}),'EXPEDIA_UNAVAILABLE'],
  [new ExpediaError({kind:'network',endpoint:'flights'}),'EXPEDIA_NETWORK_ERROR'],
  [new ExpediaAccessError('access-expired'),'ACCOUNT_VERIFICATION_REQUIRED'],
  [new ExpediaAccessError('not-enrolled'),'KEYCHAIN_SETUP_REQUIRED'],
  [new ExpediaAccessError('tenant-mismatch'),'IDENTITY_MISMATCH'],
  [new ExpediaError({kind:'verification-rejected',endpoint:'verify',status:400}),'EXPEDIA_VERIFICATION_FAILED'],
  [new ExpediaPromptError('login-timeout'),'LOGIN_TIMEOUT'],
  [new ExpediaPromptError('cancelled'),'LOGIN_CANCELLED'],
  [new StoreError('lock-lost'),'EXPEDIA_STORE_FAILED'],
  [new StoreError('busy'),'PROFILE_BUSY'],
 ];
 for(const [failure,code] of failures){
  drain();
  const {calls,search}=access(()=>{throw failure;});
  await assert.rejects(search(oneWay),{code},code);
  assert.equal(calls.length,1,code);
  const saved=onlyRecord();assert.equal(saved.status,'complete');assert.deepEqual(saved.comparisons,[]);
 }
 // An empty or unusable answer is its own failure, never an invented result.
 await assert.rejects(access(()=>response([])).search(oneWay),{code:'NO_RESULTS'});
 await assert.rejects(access(()=>({...threeOffers(),synthetic:true})).search(oneWay),{code:'UNEXPECTED_RESPONSE'});

 // Expedia's hint does not name the airline-only setup command; the airline hint is unchanged.
 const expired=await run(argv,access(()=>{throw new ExpediaAccessError('access-expired');}).search);
 assert.equal(expired.code,exitCodes.ACCOUNT_VERIFICATION_REQUIRED);assert.deepEqual(expired.out,[]);
 const text=expired.err.join('\n');
 assert.match(text,/^Profile 'home' could not complete search with source 'expedia'\. Expedia access for this profile is not currently verified\. An ordinary search requests verification itself when it is needed; there is no separate sign-in command\.\nError code: ACCOUNT_VERIFICATION_REQUIRED\n/);
 assert.doesNotMatch(text,/auth setup|auth login/);
 assert.equal(failureReasons.ACCOUNT_VERIFICATION_REQUIRED,'Account verification is required. Use auth setup for this source/profile.');
});

test('an interrupt aborts the pending search and leaves no signal handler behind',async()=>{
 drain();
 const before={int:process.listenerCount('SIGINT'),term:process.listenerCount('SIGTERM')};
 let started=()=>{};const waiting=new Promise<void>(resolve=>{started=resolve;});
 const {calls,search}=access((_request,options)=>new Promise<Raw>((_resolve,reject)=>{
  options.signal.addEventListener('abort',()=>reject(new StoreError('cancelled')),{once:true});started();
 }));
 const pending=search(oneWay);await waiting;
 assert.deepEqual({int:process.listenerCount('SIGINT'),term:process.listenerCount('SIGTERM')},{int:before.int+1,term:before.term+1});
 // Deliver the interrupt to this request's own handler only.
 (process.rawListeners('SIGINT').at(-1) as ()=>void)();
 await assert.rejects(pending,{code:'LOGIN_CANCELLED'});
 assert.equal(calls[0]!.signal.aborted,true);
 assert.deepEqual({int:process.listenerCount('SIGINT'),term:process.listenerCount('SIGTERM')},before);
 assert.equal(onlyRecord().status,'complete');
});
