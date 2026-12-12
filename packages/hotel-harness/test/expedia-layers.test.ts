import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test,type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { StoreError,type ExpediaAccess,type ExpediaRecord,type ProfileTransaction,type StoreErrorKind } from '../../expedia/src/credential-store.js';
import { startRecord } from '../../expedia/src/evidence.js';
import { ExpediaAccessError,ExpediaError,verificationReadyLine,type AccessFailureKind,type AccessOptions,type AccessStage,type SearchStaysRequest,type SearchStaysResponse } from '../../expedia/src/index.js';
import { ExpediaPromptError,type PromptOptions } from '../../expedia/src/prompt.js';
import type { StayResult,TenantStatusResponse,VerificationResponse } from '../../expedia/src/types.js';
import { runLayer,type Section } from '../src/layers/dispatch.js';
import type { LayerReader,SearchPage } from '../src/layers/reader.js';
import { layerJSON,renderLayer } from '../src/layers/render.js';
import { layerArgs,type LayerArgs,type LayerTarget } from '../src/layers/request.js';
import { expediaReader } from '../src/providers/expedia/layers.js';
import { Sessions } from '../src/session.js';
import { hotelCapabilities } from '../src/sources.js';
import { card,layerQuery } from './fixtures/layers.js';

// Implementation checks only. The Expedia service, the credential store, the code dialog and the clock are
// stand-ins written here and every identity, token, code, hotel and price is synthetic: nothing contacts
// Expedia, opens a dialog or touches the Keychain, and nothing here is evidence of live behavior.

type Testing=NonNullable<AccessOptions['testing']>;
const CONTACT='person@example.test',SAVED_TOKEN='synthetic-saved-token-7f3a',NEW_TOKEN='synthetic-new-token-c41d',TENANT='tenant-synthetic-a',CODE='135790';
const SECRETS=[CONTACT,SAVED_TOKEN,NEW_TOKEN,TENANT,CODE];
const saved:ExpediaAccess={token:SAVED_TOKEN,tenant_id:TENANT,token_kind:'bearer',expires_at:null,verified_at:'2026-11-01T00:00:00.000Z'};
const identity=(overrides:object={}):TenantStatusResponse=>({tenant_id:TENANT,contact:CONTACT,contact_type:'email',status:'active',default_pos:'US',
 quota:{limit_per_hour:60,remaining:59,used:1,reset_at:'2026-12-07T22:00:00Z'},price_watches:{active:0,total_created:0},...overrides} as TenantStatusResponse);
const stay=(name:string,total:number|null,link?:string):StayResult=>({property_id:name,name,property_type:'HOTEL',neighborhood:'Synthetic Quarter',star_rating:3,
 guest_rating:{score:8,scale:10,review_count:1},price:{amount_per_night:99,amount_total:250,amount_total_inclusive:total,currency:'USD'},free_cancellation:false,amenities:['Pool'],
 thumbnail_url:'https://images.example.test/a.jpg',deeplink_url:link,geo:{lat:0,lng:0}});
const answer=(results:StayResult[]):SearchStaysResponse=>({request_id:'synthetic',trace_id:'synthetic',cached:false,cache_ttl_seconds:0,check_in:layerQuery.checkIn,check_out:layerQuery.checkOut,nights:3,
 party:{adults:2,children:0},currency:'USD',result_count:results.length,total_available:results.length,warnings:[],results});
const INN='https://www.expedia.com/h1.Hotel-Information?chkin=2099-11-23',LODGE='https://www.expedia.com/h2.Hotel-Information';
const expedia:LayerTarget={source:'expedia',profile:'home'},ihg:LayerTarget={source:'ihg',profile:'home'};

/** One Expedia profile's store, service and dialog, the chain stand-in beside them, and everything that reached them. */
function world(t:TestContext){
 // Synthetic state in the checkout's ignored .dev folder.
 const root=path.resolve(import.meta.dirname,'../../../.dev',`expedia-hotel-test-${randomUUID()}`);fs.mkdirSync(root,{recursive:true});t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 // The private records go to a folder beside it instead of the protected runs folder.
 const evidence=`${root}-evidence`;fs.mkdirSync(evidence,{mode:0o700});t.after(()=>fs.rmSync(evidence,{recursive:true,force:true}));
 let time=Date.parse('2099-01-01T00:00:00.000Z');
 const steps:string[]=[],requests:SearchStaysRequest[]=[],responses:SearchStaysResponse[]=[],tokens:string[]=[],readiness:string[]=[];
 /** Every private record a search started, with what the search passed to it. */
 const records:{start:object;stages:AccessStage[];stays:[raw:SearchStaysResponse,shown:readonly object[]][];finished:number}[]=[];
 const w={root,steps,requests,responses,tokens,readiness,records,sessions:new Sessions(root),
  /** Where the real recorder writes; a folder that does not exist leaves it unable to write. */
  evidence,
  /** The record files as written. */
  written:()=>fs.readdirSync(evidence).map(run=>fs.readFileSync(path.join(evidence,run,'record.json'),'utf8')),
  record:{version:1,generation:3,contact_method:'email',contact:CONTACT,access:saved} as ExpediaRecord|undefined,
  /** What opening the profile's transaction rejects with, instead of running. */
  openFailure:undefined as unknown,
  tenant:(_token:string):TenantStatusResponse=>identity(),
  verify:(_code:string):VerificationResponse=>({token:NEW_TOKEN,tenant_id:TENANT,token_kind:'bearer'}),
  stays:():SearchStaysResponse=>answer([stay('Synthetic Inn',412.5,INN),stay('Synthetic Lodge',300,LODGE)]),
  ask:async(_options:PromptOptions):Promise<string>=>CODE,
  /** The profile as the device owner's setup leaves it: its directory and marker, nothing else. */
  setUp(profile='home',marker:object={version:1,source:'expedia',profile}){
   const directory=path.join(root,'expedia',profile);fs.mkdirSync(directory,{recursive:true});
   fs.writeFileSync(path.join(directory,'.harness-profile.json'),JSON.stringify(marker));
  },
  files:()=>fs.readdirSync(root,{recursive:true}).map(String).sort(),
 };
 const client:Testing['client']={
  tenant:async token=>{steps.push('tenant');return w.tenant(token);},
  signup:async()=>{steps.push('signup');return {message:'synthetic',expires_in_seconds:120};},
  verify:async(_contact,code)=>{steps.push('verify');return w.verify(code);},
  searchStays:async(token,request)=>{steps.push('stays');tokens.push(token);requests.push(request);const response=w.stays();responses.push(response);return response;},
  searchFlights:async()=>{steps.push('flights');throw new Error('a hotel search never searches flights');},
 };
 // The transaction contract of the real store: the caller's abort fences it, and it rejects only after its work settled.
 const store:Testing['store']=async(_profile,work,options)=>{
  steps.push('open');
  if(w.openFailure)throw w.openFailure;
  const fenced=new AbortController(),cancel=()=>fenced.abort(new StoreError('cancelled'));
  options?.signal?.addEventListener('abort',cancel,{once:true});
  if(options?.signal?.aborted)cancel();
  const live=(step:string)=>{if(fenced.signal.aborted)throw fenced.signal.reason;steps.push(step);};
  const tx:ProfileTransaction={signal:fenced.signal,
   read:async()=>{live('read');return w.record&&structuredClone(w.record);},
   enroll:async()=>{steps.push('enroll');throw new StoreError('store-unavailable');},
   saveAccess:async(_expected,access)=>{live('save');w.record={...w.record!,generation:w.record!.generation+1,access};return structuredClone(w.record);},
  };
  try{const value=await work(tx);if(fenced.signal.aborted)throw fenced.signal.reason;return value;}
  catch(error){throw fenced.signal.aborted?fenced.signal.reason:error;}
  finally{options?.signal?.removeEventListener('abort',cancel);steps.push('helper ended');}
 };
 const access:Testing={client,store,askCode:async options=>{steps.push('ask');return w.ask(options);},askEmail:async()=>{steps.push('email');throw new ExpediaPromptError('failed');},
  clock:{now:()=>time,sleep:async ms=>{time+=ms;}}};
 const chainCalls:string[]=[];
 const chainRead=async<T>(command:string,result:T):Promise<T>=>{chainCalls.push(command);return result;};
 const chain:LayerReader={
  search:()=>chainRead('search',{hotels:[card('Alpha')],coverage:'1 of 1 cards read.'}),
  open:input=>chainRead('open',input.hotels.map(()=>({status:'read' as const,amenities:[],information:{text:'Parking.',capturedAt:'2099-01-01T00:00:00.000Z'},rooms:[{name:'King'}]}))),
  rooms:input=>chainRead('rooms',input.rooms.map(()=>({status:'read' as const,summary:'One rate.',features:[],rates:[],verified:[]}))),
  points:()=>chainRead('points',{program:'Synthetic Rewards',balance:'1,000 points'}),
 };
 // The real recorder, writing under .dev, with each call to it kept for the test.
 const recorder:typeof startRecord=start=>{
  const real=startRecord(start,w.evidence),seen:(typeof records)[number]={start,stages:[],stays:[],finished:0};
  records.push(seen);
  return {stage:name=>{seen.stages.push(name);real.stage(name);},stays:(raw,shown)=>{seen.stays.push([raw,shown]);real.stays(raw,shown);},
   flights:(raw,shown)=>real.flights(raw,shown),finish:()=>{seen.finished+=1;return real.finish();}};
 };
 const reader=expediaReader({sessions:w.sessions,access,record:recorder});
 const run=(args:Partial<LayerArgs>&{command:LayerArgs['command']},signal?:AbortSignal)=>runLayer({targets:[expedia],queries:[layerQuery],...args},
  {sessions:w.sessions,readers:source=>source==='expedia'?reader:chain,now:()=>time,extract:async source=>({status:'ok',text:source.text??'',capturedAt:source.capturedAt}),
   context:{signal,onHumanLogin:line=>{steps.push('ready');readiness.push(line);}}});
 // One object: a test changes what the stand-ins answer by setting its properties.
 return Object.assign(w,{chainCalls,run,set:(change:Partial<typeof w>)=>{Object.assign(w,change);},search:(extra:Partial<LayerArgs>={},signal?:AbortSignal)=>run({command:'search',...extra},signal)});
}
const only=(sections:Section[])=>{assert.equal(sections.length,1);return sections[0]!;};
const hotels=(section:Section)=>(section.parts[0]!.result as SearchPage).hotels;
const noSecret=(text:string)=>{for(const secret of SECRETS)assert.equal(text.includes(secret),false,'a private value reached the output');};
/** What a search passed to its private record: the stages, how often a response was compared, how often it was finished. */
const passed=(record:{stages:AccessStage[];stays:unknown[];finished:number})=>[record.stages,record.stays.length,record.finished];
/** A written record's closed facts: its status, its stages, and each comparison's verdict and counts. */
const facts=(file:string)=>{
 const kept=JSON.parse(file);
 return {status:kept.status as string,stages:kept.stages.map((entry:{stage:string})=>entry.stage) as string[],
  comparisons:kept.comparisons.map((entry:Record<string,unknown>)=>[entry.kind,entry.verdict,entry.returned,entry.shown,entry.matched,entry.unmatched]) as unknown[][]};
};

test('a search is one request to Expedia with the saved access: its hotels, stay totals and links, and nothing saved or created here',async t=>{
 const w=world(t);w.setUp();
 const before=w.files();
 const section=only(await w.search());
 assert.deepEqual(w.steps,['open','read','tenant','stays','helper ended'],'the saved access is proven, then the search is sent once; no code is asked for');
 assert.deepEqual(w.tokens,[SAVED_TOKEN]);
 assert.deepEqual(w.requests,[{destination:'Synthetic City',check_in:'2099-11-23',check_out:'2099-11-26',adults:2,currency:'USD'}]);
 assert.equal(section.failure,undefined);
 assert.deepEqual(hotels(section),[
  {name:'Synthetic Inn',location:'Synthetic Quarter',price:{amount:'412.5',unit:'USD total for the stay',taxes:'taxes and fees included per Expedia',label:'as listed'},link:INN},
  {name:'Synthetic Lodge',location:'Synthetic Quarter',price:{amount:'300',unit:'USD total for the stay',taxes:'taxes and fees included per Expedia',label:'as listed'},link:LODGE}]);
 // The search's private record: started once for this search, given the stages as they happened, then
 // Expedia's response with the very cards the search returned, once, and finished.
 assert.equal(w.records.length,1);
 const recorded=w.records[0]!;
 assert.deepEqual(recorded.start,{tool:'hotel',operation:'search',profile:'home'});
 assert.deepEqual(passed(recorded),[['saved-access-verified','content-dispatched','content-returned'],1,1]);
 assert.equal(recorded.stays[0]![0],w.responses[0],'the response as Expedia returned it');
 assert.equal(recorded.stays[0]![1],hotels(section),'the cards the search returned');
 // What it wrote: stages, a verdict and counts; no hotel, price, link, place or private value.
 const file=w.written()[0]!;
 assert.deepEqual(facts(file),{status:'complete',stages:['saved-access-verified','content-dispatched','content-returned'],comparisons:[['stays','match',2,2,2,0]]});
 for(const value of ['Synthetic Inn','Synthetic Lodge','Synthetic Quarter','Synthetic City','412.5',INN,LODGE,'expedia.com'])assert.equal(file.includes(value),false,'a returned or requested value was written');
 noSecret(file);
 // The same request again asks Expedia again: there is no local saved result for this source, with or without --refresh.
 assert.equal(only(await w.search()).parts[0]!.cached,false);
 assert.equal(only(await w.search({refresh:true})).parts[0]!.cached,false);
 assert.equal(w.steps.filter(step=>step==='stays').length,3);
 assert.deepEqual(w.records.map(record=>[record.stays.length,record.finished]),[[1,1],[1,1],[1,1]],'one record per search');
 assert.deepEqual(w.files(),before,'no cache file, profile directory, marker or lock was written');
 assert.deepEqual(w.readiness,[]);
});

test('a private record that cannot be written changes nothing: the same hotels and no failure',async t=>{
 const w=world(t);w.setUp();
 w.set({evidence:path.join(w.root,'missing')});
 const section=only(await w.search());
 assert.equal(section.failure,undefined);
 assert.deepEqual(hotels(section).map(hotel=>hotel.name),['Synthetic Inn','Synthetic Lodge']);
 assert.deepEqual(passed(w.records[0]!),[['saved-access-verified','content-dispatched','content-returned'],1,1]);
 assert.deepEqual([w.written(),fs.existsSync(path.join(w.root,'missing'))],[[],false],'nothing was written anywhere');
});

test('the typed result keeps its shape: the link is the one addition, and no next command is offered for Expedia',async t=>{
 const w=world(t);w.setUp();
 w.set({stays:()=>answer([stay('Synthetic Inn',412.5,INN),stay('No Total Inn',null,LODGE),stay('No Link Inn',120)])});
 const sections=await w.search(),json=layerJSON('search',sections);
 assert.deepEqual(Object.keys(json),['command','sections','retry','next']);
 assert.deepEqual([json.command,json.retry,json.next],['search',[],[]]);
 assert.deepEqual(Object.keys(json.sections[0]),['source','profile','parts','notRun']);
 assert.deepEqual(Object.keys(json.sections[0].parts[0]),['query','observedAt','cached','result']);
 assert.deepEqual(Object.keys(json.sections[0].parts[0].result),['hotels','coverage']);
 assert.deepEqual(json.sections[0].parts[0].result.hotels.map((hotel:object)=>Object.keys(hotel)),[['name','location','price','link'],['name','location','price','link'],['name','location','price']]);
 assert.equal(json.sections[0].parts[0].result.hotels[1].price,'no price shown','a missing stay total is no price, never the nightly or base amount');
 noSecret(JSON.stringify(json));
 const text=renderLayer('search',sections);
 assert.deepEqual(text.split('\n'),[
  '## Expedia (profile home)',
  'Stay 2099-11-23 → 2099-11-26. Requested from Expedia at 2099-01-01T00:00:00.000Z.',
  `Query: ${JSON.stringify(layerQuery)}`,
  'Coverage: Expedia returned 3 of 3 available hotels for "Synthetic City".',
  'Hotels (name | location | distance | full-stay price | booking link):',
  `- Synthetic Inn | Synthetic Quarter | distance not shown | 412.5 USD total for the stay, taxes and fees included per Expedia (as listed) | ${INN}`,
  `- No Total Inn | Synthetic Quarter | distance not shown | no price shown | ${LODGE}`,
  '- No Link Inn | Synthetic Quarter | distance not shown | 120 USD total for the stay, taxes and fees included per Expedia (as listed) | no booking link given']);
 noSecret(text);
 // The private record compared all three cards, the one without a total and the one without a link included; neither output names it.
 assert.deepEqual(facts(w.written()[0]!).comparisons,[['stays','match',3,3,3,0]]);
 for(const output of [JSON.stringify(json),text])assert.equal(output.includes(w.evidence)||output.includes('record.json'),false);
});

test('beside a chain, the chain section and its next command are printed exactly as without Expedia',async t=>{
 const w=world(t);w.setUp();
 const mixed=await w.search({targets:[expedia,ihg]}),alone=await w.search({targets:[ihg],refresh:true});
 assert.deepEqual(mixed.map(section=>[section.source,section.failure?.code,section.parts.length]),[['expedia',undefined,1],['ihg',undefined,1]]);
 const chainBlock=(text:string)=>text.slice(text.indexOf('## IHG'));
 assert.equal(chainBlock(renderLayer('search',mixed)),chainBlock(renderLayer('search',alone)));
 assert.equal(chainBlock(renderLayer('search',alone)),[
  '## IHG (profile home)',
  'Stay 2099-11-23 → 2099-11-26. Read live at 2099-01-01T00:00:00.000Z.',
  `Query (pass as --query): ${JSON.stringify(layerQuery)}`,
  'Coverage: 1 of 1 cards read.',
  'Hotels (name for --hotels | location | distance | starting price):',
  '- Alpha | location not shown | distance not shown | $100 per night, excluding taxes (as listed)',
  '',
  'Next (examples with the first selectable names; list the names you choose, exactly as printed above):',
  `Next: npm run hotel -- open --source ihg --profile home --query '${JSON.stringify(layerQuery)}' --hotels '[{"source":"ihg","hotel":"Alpha"}]'`].join('\n'));
 assert.deepEqual(layerJSON('search',mixed).next,layerJSON('search',alone).next,'the next command names the chain only');
 // The chain's result is saved as before; Expedia's is not.
 assert.equal((await w.search({targets:[expedia,ihg]})).map(section=>section.parts[0]!.cached).join(),'false,true');
});

test('what Expedia cannot serve fails its own section before any profile, saved result or access, and the chain continues',async t=>{
 const w=world(t);
 // No Expedia profile exists: a refusal that came after the profile check would be CREDENTIAL_SETUP_REQUIRED.
 const both=[expedia,ihg];
 const refusedSearch=async(query:object)=>{
  const sections=await w.search({targets:both,queries:[{...layerQuery,...query}],refresh:true});
  assert.deepEqual(sections.map(section=>[section.failure?.code,section.parts.length]),[['EXPEDIA_UNSUPPORTED',0],[undefined,1]],JSON.stringify(query));
  return sections[0]!.failure!.message;
 };
 assert.match(await refusedSearch({brand:'Synthetic Brand'}),/no brand filter/);
 assert.match(await refusedSearch({name:'n'.repeat(101)}),/at most 100 characters/);
 assert.match(await refusedSearch({maxDistance:8.04672,distanceUnit:'mi'}),/whole number from 1 to 200 .* km/);
 assert.match(await refusedSearch({maxDistance:2.5,distanceUnit:'km'}),/whole number from 1 to 200/);
 assert.match(await refusedSearch({maxDistance:201,distanceUnit:'km'}),/whole number from 1 to 200/);
 assert.match(await refusedSearch({payments:['points']}),/cash prices only/);
 // The other views: each needs the chain's saved result of the level before.
 await w.search({targets:[ihg]});
 const stayArgs={query:JSON.stringify(layerQuery),source:['expedia','ihg'],profile:['home']};
 const open=layerArgs('open',{...stayArgs,hotels:JSON.stringify([{source:'ihg',hotel:'Alpha'}])});
 assert.deepEqual(open.hotels,[{source:'ihg',hotel:'Alpha'}],'the source without the command needs no entry');
 const opened=await w.run(open);
 assert.deepEqual(opened.map(section=>[section.failure?.code,section.parts.length]),[['EXPEDIA_UNSUPPORTED',0],[undefined,1]]);
 assert.match(opened[0]!.failure!.message,/no open command; it answers search only/);
 // An entry naming Expedia is still a valid request; its section says the same.
 const named=await w.run(layerArgs('rooms',{...stayArgs,rooms:JSON.stringify([{source:'expedia',hotel:'Synthetic Inn',room:'King'},{source:'ihg',hotel:'Alpha',room:'King'}])}));
 assert.deepEqual(named.map(section=>[section.failure?.code,section.parts.length]),[['EXPEDIA_UNSUPPORTED',0],[undefined,1]]);
 const points=await w.run(layerArgs('points',{source:['expedia','ihg'],profile:['home']}));
 assert.deepEqual(points.map(section=>[section.failure?.code,section.parts.length]),[['EXPEDIA_UNSUPPORTED',0],[undefined,1]]);
 // A chain still needs its entry, and an entry still needs its source among the command's.
 assert.throws(()=>layerArgs('open',{...stayArgs,hotels:JSON.stringify([{source:'expedia',hotel:'Synthetic Inn'}])}),{code:'INVALID_INPUT'});
 assert.throws(()=>layerArgs('open',{...stayArgs,source:['ihg'],hotels:JSON.stringify([{source:'ihg',hotel:'Alpha'},{source:'expedia',hotel:'Synthetic Inn'}])}),{code:'INVALID_INPUT'});
 assert.deepEqual(w.steps,[],'nothing opened the Expedia profile, its store, its service or a dialog');
 assert.deepEqual([w.records,w.written()],[[],[]],'no private record is started for a request Expedia never receives');
 assert.deepEqual(w.files().filter(file=>file.startsWith('expedia')),[]);
 assert.deepEqual(renderLayer('points',points).split('\n').slice(0,2),['## Expedia (profile home)','EXPEDIA_UNSUPPORTED: Expedia cannot take this request. Nothing was requested from Expedia; other sources are reported separately. Expedia has no points command; it answers search only.']);
});

test('default payments search Expedia for cash while the chain reads its own payments',async t=>{
 const w=world(t);w.setUp();
 assert.deepEqual(layerQuery.payments,['cash','points']);
 assert.deepEqual((await w.search({targets:[expedia,ihg]})).map(section=>section.failure?.code),[undefined,undefined]);
 assert.deepEqual(hotelCapabilities.expedia,{payments:['cash'],views:['search'],cache:false,access:'api'});
 for(const chain of ['ihg','hilton','marriott'] as const)assert.deepEqual([hotelCapabilities[chain].views,hotelCapabilities[chain].cache,hotelCapabilities[chain].access],[['search','open','rooms','points'],true,'chrome']);
});

test('a profile that was never set up is CREDENTIAL_SETUP_REQUIRED: nothing is created, enrolled or asked',async t=>{
 const w=world(t);
 const absent=only(await w.search());
 assert.deepEqual([absent.failure?.code,absent.failure?.step,absent.parts.length],['CREDENTIAL_SETUP_REQUIRED','expedia-profile',0]);
 assert.deepEqual(w.files(),[],'the search created no profile');
 // A directory without the marker is not a set-up profile either.
 fs.mkdirSync(path.join(w.root,'expedia','home'),{recursive:true});
 assert.equal(only(await w.search()).failure?.code,'CREDENTIAL_SETUP_REQUIRED');
 assert.deepEqual(w.files(),['expedia','expedia/home']);
 // A marker that names another profile is never used as this one.
 w.setUp('home',{version:1,source:'expedia',profile:'work'});
 assert.equal(only(await w.search()).failure?.code,'PROFILE_MISMATCH');
 assert.deepEqual(w.steps,[],'the store, the service and the dialogs were never reached');
 assert.deepEqual(w.records,[],'and no private record was started');
 // Set up, but without an enrolled contact: the store is read, and nothing is requested from Expedia.
 w.setUp();w.set({record:undefined});
 const unenrolled=only(await w.search());
 assert.deepEqual([unenrolled.failure?.code,unenrolled.failure?.message],['CREDENTIAL_SETUP_REQUIRED','This Expedia profile has no enrolled contact.']);
 assert.deepEqual(w.steps,['open','read','helper ended']);
 assert.deepEqual(w.records.map(passed),[[[],0,1]],'the failed access has its finished record, with no stage and nothing compared');
});

test('absent access is recovered inside the request: one readiness line, the code, then the original search once',async t=>{
 const w=world(t);w.setUp();
 w.set({record:{...w.record!,access:null}});
 // While the dialog is open, the request's one record is still running and already holds the stages so far.
 let whileAsking:unknown;
 w.set({ask:async()=>{whileAsking=[w.records.length,[...w.records[0]!.stages],w.records[0]!.finished,facts(w.written()[0]!).status];return CODE;}});
 const section=only(await w.search());
 assert.deepEqual(w.steps,['open','read','signup','ready','ask','verify','tenant','save','stays','helper ended']);
 assert.deepEqual(whileAsking,[1,['saved-access-absent','verification-requested'],0,'running']);
 assert.deepEqual(passed(w.records[0]!),[['saved-access-absent','verification-requested','code-submitted','new-access-verified','access-saved','content-dispatched','content-returned'],1,1]);
 assert.equal(w.records[0]!.stays[0]![1],hotels(section));
 noSecret(w.written().join());
 assert.deepEqual(w.readiness,[verificationReadyLine('home')],'only the fixed readiness line, once');
 assert.equal(w.readiness[0],"Enter the Expedia verification code for profile 'home' in the dialog on this Mac. This request will resume automatically; press Cancel in the dialog to cancel.");
 assert.deepEqual(w.tokens,[NEW_TOKEN]);
 assert.deepEqual(hotels(section).map(hotel=>hotel.name),['Synthetic Inn','Synthetic Lodge']);
 noSecret(JSON.stringify(layerJSON('search',[section]))+renderLayer('search',[section])+w.readiness.join());
 // The next search uses the access that was saved: no second code.
 w.steps.length=0;
 await w.search();
 assert.deepEqual(w.steps,['open','read','tenant','stays','helper ended']);
});

test('expired saved access is recovered; a rate limit, a refusal or an outage is reported as itself and asks for nothing',async t=>{
 const w=world(t);w.setUp();
 const provider=(kind:ConstructorParameters<typeof ExpediaError>[0]['kind'],status:number)=>new ExpediaError({kind,endpoint:'tenant',status});
 w.set({tenant:token=>{if(token===SAVED_TOKEN)throw provider('auth-expired',401);return identity();}});
 assert.equal(only(await w.search()).failure,undefined);
 assert.deepEqual(w.steps,['open','read','tenant','signup','ready','ask','verify','tenant','save','stays','helper ended']);
 assert.deepEqual(passed(w.records[0]!),[['saved-access-expired','verification-requested','code-submitted','new-access-verified','access-saved','content-dispatched','content-returned'],1,1]);
 for(const [kind,status,code] of [['rate-limited',429,'EXPEDIA_RATE_LIMITED'],['refused',403,'EXPEDIA_ACCESS_REFUSED'],['unavailable',503,'EXPEDIA_UNAVAILABLE'],['network',0,'EXPEDIA_NETWORK_ERROR']] as const){
  w.steps.length=0;w.readiness.length=0;
  w.set({tenant:()=>{throw provider(kind,status);}});
  const failed=only(await w.search()).failure!;
  assert.deepEqual([failed.code,failed.step],[code,`expedia-${kind}`]);
  assert.deepEqual(w.steps,['open','read','tenant','helper ended'],`${kind}: no code was requested, nothing was searched or retried`);
  assert.deepEqual(w.readiness,[]);
  assert.deepEqual(passed(w.records.at(-1)!),[[],0,1],`${kind}: its record is finished with no stage and nothing compared`);
 }
});

test('access Expedia rejects during the search is SIGNED_OUT: no second verification and no second search',async t=>{
 const w=world(t);w.setUp();
 w.set({stays:()=>{throw new ExpediaError({kind:'auth-expired',endpoint:'stays',status:401});}});
 const failed=only(await w.search()).failure!;
 assert.deepEqual([failed.code,failed.step,failed.message],['SIGNED_OUT','expedia-access-expired','Expedia rejected the verified access during the search; the search was not repeated.']);
 assert.deepEqual(w.steps,['open','read','tenant','stays','helper ended']);
 // The failed search's record is finished too: the stages up to the search, and no comparison.
 assert.deepEqual(passed(w.records[0]!),[['saved-access-verified','content-dispatched'],0,1]);
 assert.deepEqual(facts(w.written()[0]!),{status:'complete',stages:['saved-access-verified','content-dispatched'],comparisons:[]});
});

test('every closed failure kind of the shared access has its agreed code, the shared fixed sentence and no private value',async t=>{
 const w=world(t);w.setUp();
 const definition=JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname,'../../domain_api/definitions/hotel.json'),'utf8')).errors as Record<string,string>;
 const store=(kind:StoreErrorKind)=>new StoreError(kind),provider=(kind:ConstructorParameters<typeof ExpediaError>[0]['kind'])=>new ExpediaError({kind,endpoint:'stays'});
 // The agreed table (kind → hotel code) with one rejection of each kind.
 const agreed:Record<AccessFailureKind,[code:string,rejection:Error]>={
  'setup-required':['CREDENTIAL_SETUP_REQUIRED',new ExpediaAccessError('not-enrolled')],
  'keychain-locked':['CREDENTIAL_LOCKED',store('keychain-locked')],
  'invalid-record':['CREDENTIAL_INVALID_PAYLOAD',store('invalid-record')],
  busy:['PROFILE_BUSY',store('busy')],
  'lock-lost':['EXPEDIA_STORE_FAILED',store('lock-lost')],timeout:['EXPEDIA_STORE_FAILED',store('timeout')],conflict:['EXPEDIA_STORE_FAILED',store('conflict')],
  'store-unavailable':['EXPEDIA_STORE_FAILED',store('store-unavailable')],closed:['EXPEDIA_STORE_FAILED',store('closed')],
  cancelled:['LOGIN_CANCELLED',new ExpediaPromptError('cancelled')],
  'login-timeout':['LOGIN_TIMEOUT',new ExpediaPromptError('login-timeout')],
  'verification-failed':['EXPEDIA_VERIFICATION_FAILED',new ExpediaError({kind:'verification-locked',endpoint:'verify'})],
  'verification-required':['SIGNED_OUT',new ExpediaAccessError('verification-required')],
  'access-expired':['SIGNED_OUT',new ExpediaAccessError('access-expired')],
  'identity-mismatch':['PROFILE_MISMATCH',new ExpediaAccessError('tenant-mismatch')],
  'rate-limited':['EXPEDIA_RATE_LIMITED',provider('rate-limited')],
  refused:['EXPEDIA_ACCESS_REFUSED',provider('refused')],
  unavailable:['EXPEDIA_UNAVAILABLE',provider('unavailable')],
  network:['EXPEDIA_NETWORK_ERROR',provider('network')],
  'invalid-request':['INVALID_SEARCH',provider('invalid-request')],
  'ambiguous-destination':['DESTINATION_AMBIGUOUS',provider('ambiguous-destination')],
  unexpected:['UNEXPECTED_RESPONSE',provider('unexpected')],
 };
 for(const [kind,[code,rejection]] of Object.entries(agreed)){
  w.set({openFailure:rejection});
  const failed=only(await w.search()).failure!;
  assert.deepEqual([failed.code,failed.step],[code,`expedia-${kind}`],kind);
  assert.ok(Object.hasOwn(definition,code),`${code} is a failure the hotel tool defines`);
  if(kind!=='unexpected')assert.equal(failed.message,rejection.message,kind);
  assert.deepEqual(Object.keys(failed).sort(),['code','message','step'],'a failure carries no other field');
 }
 // Anything unrecognised is the utility's own sentence: no exception text leaves the process.
 w.set({openFailure:new Error(`raw reply naming ${CONTACT} and ${SAVED_TOKEN}`)});
 const unknown=only(await w.search()).failure!;
 assert.deepEqual([unknown.code,unknown.step],['UNEXPECTED_RESPONSE','expedia-unexpected']);
 assert.equal(unknown.message,'The hotel operation returned an unexpected response. No successful login or search is claimed; inspect the diagnostic for the failing component.');
 noSecret(JSON.stringify(unknown));
});

test('an ambiguous destination offers the places Expedia named, as the chains do, and a response that is not a result is refused',async t=>{
 const w=world(t);w.setUp();
 w.set({stays:()=>{throw new ExpediaError({kind:'ambiguous-destination',endpoint:'stays',status:400,candidates:['Synthetic City, North','Synthetic City, South']});}});
 const failed=only(await w.search()).failure!;
 assert.deepEqual([failed.code,failed.choices],['DESTINATION_AMBIGUOUS',['Synthetic City, North','Synthetic City, South']]);
 assert.equal(failed.message,'Expedia matched more than one destination. Offered choices: Synthetic City, North | Synthetic City, South.');
 w.set({stays:()=>({...answer([stay('Synthetic Inn',412.5,INN)]),synthetic:true})});
 const synthetic=only(await w.search());
 assert.deepEqual([synthetic.failure?.code,synthetic.parts.length],['UNEXPECTED_RESPONSE',0],'a synthetic response is never shown as hotels');
 assert.deepEqual(passed(w.records.at(-1)!),[['saved-access-verified','content-dispatched','content-returned'],0,1],'a response that was not shown is not compared');
});

test('cancelling the request while the code dialog is open ends the dialog and the transaction before the search returns; nothing is verified, saved or searched',async t=>{
 const w=world(t);w.setUp();
 w.set({record:{...w.record!,access:null}});
 const request=new AbortController();
 // The dialog stand-in: open until its signal aborts, then closed.
 w.set({ask:options=>new Promise((_resolve,reject)=>{
  options.signal.addEventListener('abort',()=>{w.steps.push('dialog closed');reject(new ExpediaPromptError('aborted'));},{once:true});
  queueMicrotask(()=>request.abort());
 })});
 const failed=only(await w.search({},request.signal)).failure!;
 assert.deepEqual([failed.code,failed.step],['LOGIN_CANCELLED','expedia-cancelled']);
 assert.deepEqual(w.steps,['open','read','signup','ready','ask','dialog closed','helper ended']);
 assert.equal(w.record!.access,null);
 assert.deepEqual(passed(w.records[0]!),[['saved-access-absent','verification-requested'],0,1]);
});

test('without a caller signal the command\'s own interrupt handler cancels the transaction, and is removed afterwards',async t=>{
 const w=world(t);w.setUp();
 w.set({record:{...w.record!,access:null}});
 const before=process.listenerCount('SIGINT');
 w.set({ask:options=>new Promise((_resolve,reject)=>{
  options.signal.addEventListener('abort',()=>reject(new ExpediaPromptError('aborted')),{once:true});
  assert.equal(process.listenerCount('SIGINT'),before+1);
  // What Ctrl-C runs: the handler this command installed last.
  queueMicrotask(()=>(process.listeners('SIGINT').at(-1) as ()=>void)());
 })});
 const failed=only(await w.search()).failure!;
 assert.equal(failed.code,'LOGIN_CANCELLED');
 assert.deepEqual(w.steps.slice(-2),['ask','helper ended']);
 assert.equal(process.listenerCount('SIGINT'),before);
});

test('flexible dates ask Expedia once per stay in order, and stop at the first failure',async t=>{
 const w=world(t);w.setUp();
 const later={...layerQuery,checkIn:'2099-11-24',checkOut:'2099-11-27'},last={...layerQuery,checkIn:'2099-11-25',checkOut:'2099-11-28'};
 let calls=0;
 w.set({stays:()=>{if(++calls===2)throw new ExpediaError({kind:'rate-limited',endpoint:'stays',status:429});return answer([stay('Synthetic Inn',412.5,INN)]);}});
 const section=only(await w.search({queries:[layerQuery,later,last]}));
 assert.deepEqual(w.requests.map(request=>request.check_in),['2099-11-23','2099-11-24']);
 assert.deepEqual([section.parts.length,section.failure?.code,section.notRun],[1,'EXPEDIA_RATE_LIMITED',[last]]);
 assert.deepEqual(w.records.map(record=>[record.stays.length,record.finished]),[[1,1],[0,1]],'one record per stay that was asked');
});

const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
test('the command line lists Expedia as its own kind of source and has no setup command for it',t=>{
 const home=path.resolve(import.meta.dirname,'../../../.dev',`expedia-hotel-cli-${randomUUID()}`);fs.mkdirSync(home,{recursive:true});t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const hotel=(...args:string[])=>spawnSync(process.execPath,['--import','tsx',cli,...args],{encoding:'utf8',timeout:30000,env:{...process.env,HOME:home}});
 const data=path.join(home,'Library','Application Support','Personal Assistant');
 assert.deepEqual(hotel('sources').stdout.trimEnd().split('\n'),[
  'ihg — IHG Hotels & Resorts; USD, cash/points/cash_points; ordinary Chrome, one room, 1–3 adults, no children.',
  'hilton — Hilton; USD, cash/points/cash_points; ordinary Chrome, one room, 1–3 adults, no children.',
  'marriott — Marriott; USD, cash/points; ordinary Chrome, one room, 1–3 adults, no children.',
  'expedia — Expedia; USD, cash; its own service (no Chrome), search only with booking links, one room, 1–3 adults, no children.']);
 for(const command of [['auth','status'],['auth','enroll'],['auth','migrate'],['profile','add']]){
  const child=hotel(...command,'--source','expedia','--profile','home');
  assert.equal(child.status,1,command.join(' '));
  assert.match(child.stderr,/^Expedia INVALID_INPUT: Expedia has no hotel auth or profile add command/m);
  assert.equal(child.stdout,'');
 }
 // A search of a profile that was never set up: the Expedia section's own failure as typed JSON, exit 1.
 const search=hotel('search','--source','expedia','--profile','home','--destination','Synthetic City','--check-in','2099-11-23','--check-out','2099-11-26','--adults','2','--json');
 const json=JSON.parse(search.stdout);
 assert.deepEqual([search.status,json.command,json.sections[0].failure.code,json.sections[0].parts,json.next],[1,'search','CREDENTIAL_SETUP_REQUIRED',[],[]]);
 assert.equal(search.stderr,'');
 const points=hotel('points','--source','expedia','--profile','home','--json');
 assert.deepEqual([points.status,JSON.parse(points.stdout).sections[0].failure.code],[1,'EXPEDIA_UNSUPPORTED']);
 assert.equal(fs.existsSync(path.join(data,'browser-profiles')),false,'no command created a profile, a lock or a cache for Expedia');
 assert.equal(fs.existsSync(path.join(data,'runs','expedia')),false,'and none started a private record: nothing was asked of Expedia');
});
