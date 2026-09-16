import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {build} from 'esbuild';
import type {HotelResult,RoomOption} from '../src/types.js';

interface FixtureResult {
 result:HotelResult; blocked?:{code:string;step?:string}; expanded?:HotelResult; projected?:HotelResult; rendered:string; roomCacheFiles:string[];
 cached?:{rooms:RoomOption[];pointsChecked:boolean;coverage:string};
 events:string[]; openBrowsers:number; openPages:number; credentialCalls:number; recoveryCalls:number; browserLaunches:number; accountReads:number; profileEnsures:number; connectionReads:number; boundConnectionReads:number; hostCalls:number;
}

async function runSearchFixture(failPostCheck:boolean,scan=false,extension=false,source:'ihg'|'hilton'|'marriott'=extension?'hilton':'ihg',cacheChange=''):Promise<FixtureResult>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hotel-room-account-check-'));
 try{
  const entry=path.resolve('packages/hotel-harness/src/search.ts');
  const errors=path.join(path.dirname(entry),'errors.ts');
  const recovery=path.join(path.dirname(entry),'recovery.ts');
  const outfile=path.join(root,'search-fixture.mjs');
  const fixtures:Record<string,string>={
   'hotel-fixture-state':`
    export const state={root:process.argv[2],failPostCheck:process.argv[3]==='fail',scan:process.argv[4]==='scan',extension:process.argv[5]==='extension',source:process.argv[6],cacheChange:process.argv[7],events:[],openBrowsers:0,openPages:0,credentialCalls:0,recoveryCalls:0,browserLaunches:0,accountReads:0,profileEnsures:0,connectionReads:0,boundConnectionReads:0,hostCalls:0};
    export const provenance='synthetic-account-provenance';
    export const rooms=[{code:'KING',name:'Synthetic verified King room',description:'Room only',currency:'USD',cashRefundable:{
     currency:'USD',rateCode:'FLEX',rateName:'Flexible',averageNightlyWithFees:120,averageNightlyWithTaxes:140,stayTotalWithTaxes:280,
     refundable:true,taxesIncluded:'included',feesIncluded:'included',charges:[],feeInformation:[]
    }}];
   `,
   './browser-connection.js':`
    import {state} from 'hotel-fixture-state';import {HotelError} from ${JSON.stringify(errors)};
    export function hasHotelConnection(){state.connectionReads++;return state.extension;}
    export function readBoundHotelConnection(){state.boundConnectionReads++;throw new HotelError('HOTEL_ACCOUNT_CONNECT_REQUIRED');}
    export function hotelBrowserError(error){return error instanceof HotelError?error:new HotelError('BROWSER_ERROR');}
    export async function connectHotelBrowser(){throw new Error('Unexpected browser account operation');}
   `,
   './recovery.js':`import {state} from 'hotel-fixture-state';import {withHotelRecovery as realRecovery,recoverHotel as realRecover} from ${JSON.stringify(recovery)};export async function withHotelRecovery(...args){state.recoveryCalls++;return realRecovery(...args);}export async function recoverHotel(...args){state.recoveryCalls++;return realRecover(...args);}`,
   '../../browser-extension/src/hotel/host.js':`import {state} from 'hotel-fixture-state';export async function createHotelHost(){state.hostCalls++;throw new Error('Unexpected ordinary-browser operation');}`,
   './browser.js':`export function resolveBackground(headed=false,background){return background??!headed;}`,
   './session.js':`
    import fs from 'node:fs';import path from 'node:path';
    import {state} from 'hotel-fixture-state';
    import {HotelError} from ${JSON.stringify(errors)};export {HotelError};
    export function validate(source,profile){if(!['ihg','hilton','marriott'].includes(source)||profile!=='fixture')throw new HotelError('INVALID_INPUT');}
    export class Sessions {
     ensure(source,profile){state.profileEnsures++;validate(source,profile);const directory=path.join(state.root,source,profile);fs.mkdirSync(directory,{recursive:true,mode:0o700});return directory;}
     async locked(source,profile,work){return work(this.ensure(source,profile));}
    }
    export function requireCleanSession(){}
    export async function launchBrowser(){state.browserLaunches++;state.openBrowsers++;return {setDefaultTimeout(){}};}
    export async function closeBrowser(){state.openBrowsers--;}
    export async function withWorkingPage(context,work){
     const page={phase:'new',async goto(){this.phase='home';return {status:()=>200};}};
     state.openPages++;try{return await work(page);}finally{state.openPages--;}
    }
    export async function waitForHotelSession(){}
    export async function connect(){throw new Error('Unexpected authentication setup');}
   `,
   './account.js':`
    import path from 'node:path';import {state,provenance} from 'hotel-fixture-state';
    import {HotelError} from ${JSON.stringify(errors)};
    export function hotelBinding(){state.accountReads++;return {fixture:true};}
    export function bindingProvenance(){return provenance;}
    export function hotelBrowser(directory){return path.join(directory,'browser');}
    export async function verifyHotelAccount(page){
     if(page.phase==='room-loaded'){
      state.events.push('post-load-account-check');
      if(state.failPostCheck)throw new HotelError('NETWORK_ERROR');
     }
    }
   `,
   './providers/registry.js':`
    import {state,rooms} from 'hotel-fixture-state';
    const provider={id:'ihg',homeURL:'https://fixture.example.test/',loginURL:'https://fixture.example.test/',
     async sessionState(){return 'authenticated';},async readIdentity(){return 'synthetic-identity';},
     async search(page,query){
      state.events.push('hotel-search');page.phase='search-loaded';
      return {version:5,query,capturedAt:new Date().toISOString(),cached:false,coverage:'Synthetic hotel listing.',resolvedDestination:query.destination,
       hotels:Array.from({length:state.scan?3:1},(_,i)=>({code:'TEST'+(i+1),name:'Synthetic hotel '+(i+1),brand:'Holiday Inn',address:'Miami',currency:'USD',availability:'OPEN',distanceKm:i,priceBasis:'unverified',roomLink:'https://fixture.example.test/rooms'}))};
     },
     async loadRooms(page,query,hotel){state.events.push(state.scan?'room-loaded-'+hotel.code:'room-loaded');page.phase='room-loaded';const captured=structuredClone(rooms);if(state.scan){const quote=captured[0].cashRefundable;quote.stayTotalWithTaxes={TEST1:700,TEST2:400,TEST3:200}[hotel.code];quote.averageNightlyWithTaxes=quote.stayTotalWithTaxes/2;}return {rooms:captured,pointsChecked:true,coverage:'Synthetic complete room capture.'};}
    };
    export function hotelProvider(){return provider;}
   `,
   './credentials.js':`
    import {state} from 'hotel-fixture-state';
    export async function hotelCredentials(){state.credentialCalls++;throw new Error('Unexpected credential operation');}
   `,
  };
  // Keep search orchestration, validation, rendering, recovery policy and cache
  // writes real. Only external provider/session/account operations are synthetic.
  // This is a regression fixture, not live browser or credential acceptance.
  const driver=`
   import fs from 'node:fs';import path from 'node:path';
   import {searchHotels,renderHotels,hotelJSON} from ${JSON.stringify(entry)};
   import {state} from 'hotel-fixture-state';
   const checkIn=new Date(Date.now()+45*86400000).toISOString().slice(0,10);
   const checkOut=new Date(Date.parse(checkIn)+2*86400000).toISOString().slice(0,10);
   const query={source:state.source,profile:'fixture',destination:'Miami, FL, United States',checkIn,checkOut,occupancy:[{adults:1,childAges:[]}],currency:'USD',payments:['cash','points']};
   if(state.source!=='ihg'){let blocked;try{await searchHotels(query);}catch(error){blocked={code:error.code,step:error.step};}process.stdout.write(JSON.stringify({blocked,events:state.events,credentialCalls:state.credentialCalls,openBrowsers:state.openBrowsers,recoveryCalls:state.recoveryCalls,browserLaunches:state.browserLaunches,accountReads:state.accountReads,profileEnsures:state.profileEnsures,connectionReads:state.connectionReads,boundConnectionReads:state.boundConnectionReads,hostCalls:state.hostCalls}));}
   else {
   const result=await searchHotels(query,{refresh:true,background:true,limit:1,...(state.scan?{scanLimit:2,budgets:{cash:{max:500}}}:{})});
   if(state.cacheChange){
    const cacheDirectory=path.join(state.root,'ihg','fixture','.hotel-cache','room-cache');
    const file=path.join(cacheDirectory,fs.readdirSync(cacheDirectory)[0]);const saved=JSON.parse(fs.readFileSync(file,'utf8'));
    if(state.cacheChange==='old-version')saved.version=6;
    else {
     const arrival=state.cacheChange==='shifted-mixed-dates'?new Date(Date.parse(checkIn)+3*86400000).toISOString().slice(0,10):checkIn;
     const daily=[arrival,new Date(Date.parse(arrival)+86400000).toISOString().slice(0,10)].map(stayDate=>({stayDate,points:5000}));
     saved.rooms[0].cashPoints=[{rateCode:'REWARD',rateName:'Reward Nights',depositId:'SPLIT1',rewardOfferIndex:1,productLabel:'Points + Cash',currency:'USD',
      totalPoints:10000,averageDailyPoints:5000,daily,totalCash:50,averageDailyCash:25,totalPointsPurchased:10000,totalPointsRedeemed:20000,
      redemption:{totalPoints:20000,averageDailyPoints:10000,daily:daily.map(day=>({...day,points:10000}))},consent:'Native purchase consent data',cashRefundRules:'Cash purchase is non-refundable',pointsRefundRules:'Points return on eligible cancellation',additionalCashCharges:'unverified',
      feeInformation:state.cacheChange==='malformed-mixed-fees'?[{name:'Resort fee',values:null}]:[]}];
     saved.rooms[0].cashPointsCoverage={status:'available'};
    }
    fs.writeFileSync(file,JSON.stringify(saved));
   }
   const expanded=state.scan?await searchHotels(query,{background:true,limit:1,scanLimit:3,budgets:{cash:{max:250}}}):state.cacheChange?await searchHotels(query,{background:true,limit:1}):undefined;
   const directory=path.join(state.root,'ihg','fixture','.hotel-cache','room-cache');
   const roomCacheFiles=fs.existsSync(directory)?fs.readdirSync(directory):[];
   const cached=roomCacheFiles.length?JSON.parse(fs.readFileSync(path.join(directory,roomCacheFiles[0]),'utf8')):undefined;
   process.stdout.write(JSON.stringify({result,expanded,projected:hotelJSON(result,{limit:1}),rendered:renderHotels(result,{limit:1}),roomCacheFiles,cached,
    events:state.events,openBrowsers:state.openBrowsers,openPages:state.openPages,credentialCalls:state.credentialCalls}));
   }
  `;
  await build({stdin:{contents:driver,resolveDir:path.dirname(entry),sourcefile:'room-account-check-fixture.ts',loader:'ts'},outfile,bundle:true,platform:'node',format:'esm',logLevel:'silent',plugins:[{
   name:'synthetic-hotel-boundaries',setup(b){
    b.onResolve({filter:/.*/},args=>{
     if(args.path===errors)return {path:errors,namespace:'file'};
     if(args.path===recovery)return {path:recovery,namespace:'file'};
     if(Object.hasOwn(fixtures,args.path))return {path:args.path,namespace:'fixture'};
     if(args.path==='playwright-core')return {path:args.path,namespace:'fixture'};
    });
    b.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:args.path==='playwright-core'?
     'export const chromium={launch(){throw new Error("Unexpected browser");},launchPersistentContext(){throw new Error("Unexpected browser");}};':fixtures[args.path]!,loader:'js'}));
   },
  }]});
  const child=spawnSync(process.execPath,[outfile,root,failPostCheck?'fail':'success',scan?'scan':'single',extension?'extension':'managed',source,cacheChange],{encoding:'utf8',timeout:10000});
  assert.equal(child.error,undefined);assert.equal(child.status,0,child.stderr);assert.equal(child.stderr,'');
  return JSON.parse(child.stdout) as FixtureResult;
 }finally{fs.rmSync(root,{recursive:true,force:true});}
}

test('post-load account NETWORK_ERROR leaves no renderable room quotes or room cache',async()=>{
 const output=await runSearchFixture(true);
 assert.deepEqual(output.events,['hotel-search','room-loaded','post-load-account-check']);
 const hotel=output.result.hotels[0]!;
 assert.equal(hotel.roomsError,'NETWORK_ERROR');
 assert.equal(hotel.rooms,undefined);
 assert.equal(hotel.pointsChecked,undefined);
 assert.equal(hotel.roomsCoverage,undefined);
 assert.equal(hotel.roomsCapturedAt,undefined);
 assert.equal(hotel.roomsCached,undefined);
 assert.deepEqual(output.roomCacheFiles,[]);
 assert.match(output.rendered,/Partial failures: .*NETWORK_ERROR/);
 assert.doesNotMatch(output.rendered,/Synthetic verified King room|280\.00|140\.00/);
 assert.equal(output.openBrowsers,0);assert.equal(output.openPages,0);assert.equal(output.credentialCalls,0);
});

test('successful post-load account verification permits returning and caching room quotes',async()=>{
 const output=await runSearchFixture(false);
 assert.deepEqual(output.events,['hotel-search','room-loaded','post-load-account-check']);
 const hotel=output.result.hotels[0]!;
 assert.equal(hotel.roomsError,undefined);
 assert.equal(hotel.rooms?.length,1);
 assert.equal(hotel.rooms?.[0]?.cashRefundable?.stayTotalWithTaxes,280);
 assert.equal(hotel.pointsChecked,true);
 assert.equal(hotel.roomsCoverage,'Synthetic complete room capture.');
 assert.equal(hotel.roomsCached,false);
 assert.ok(Number.isFinite(Date.parse(hotel.roomsCapturedAt!)));
 assert.equal(output.roomCacheFiles.length,1);
 assert.match(output.roomCacheFiles[0]!,/\.json$/);
 assert.deepEqual(output.cached?.rooms,hotel.rooms);
 assert.equal(output.cached?.pointsChecked,true);
 assert.equal(output.cached?.coverage,hotel.roomsCoverage);
 assert.match(output.rendered,/Synthetic verified King room/);
 assert.match(output.rendered,/280\.00 total with taxes\/fees/);
 assert.equal(output.openBrowsers,0);assert.equal(output.openPages,0);assert.equal(output.credentialCalls,0);
});


test('scan prices beyond display limit and reuses complete room captures with broader scan and different budgets',async()=>{
 const output=await runSearchFixture(false,true);
 assert.deepEqual(output.events.filter(event=>event.startsWith('room-loaded')),['room-loaded-TEST1','room-loaded-TEST2','room-loaded-TEST3']);
 assert.deepEqual(output.result.scan,{candidateHotels:3,scannedHotels:2,pricedHotels:2,eligibleHotels:1,scanLimit:2,truncated:true,ranking:'cash total within priced set',budgetUnverifiedOffers:0});
 assert.equal(output.projected?.hotels.length,1);assert.equal(output.projected?.hotels[0]?.code,'TEST2');
 assert.equal(output.result.hotels[0]?.offers?.[0]?.eligibility,'over-budget');
 assert.equal(output.result.hotels[2]?.offers,undefined);
 assert.equal(output.expanded?.cached,true);assert.equal(output.expanded?.scan?.scannedHotels,3);
 assert.equal(output.expanded?.hotels[2]?.offers?.[0]?.eligibility,'eligible');
 assert.equal(output.expanded?.hotels[1]?.offers?.[0]?.eligibility,'over-budget');
 assert.equal(output.expanded?.hotels[0]?.roomsCached,true);assert.equal(output.expanded?.hotels[1]?.roomsCached,true);
 assert.equal(output.expanded?.hotels[2]?.roomsCached,false);
 assert.equal(output.openBrowsers,0);assert.equal(output.credentialCalls,0);
});


test('configured but unbound Hilton ordinary-browser search requires account attachment before browser or Keychain recovery',async()=>{
 const output=await runSearchFixture(false,false,true);
 assert.deepEqual(output.blocked,{code:'HOTEL_ACCOUNT_CONNECT_REQUIRED'});
 assert.deepEqual(output.events,[]);assert.equal(output.openBrowsers,0);assert.equal(output.credentialCalls,0);
 assert.equal(output.recoveryCalls,0);assert.equal(output.browserLaunches,0);assert.equal(output.accountReads,0);assert.equal(output.profileEnsures,1);assert.equal(output.connectionReads,1);assert.equal(output.boundConnectionReads,1);assert.equal(output.hostCalls,0);
});


for(const source of ['hilton','marriott'] as const)test(`${source} search refusal stops before account, cache, browser or credential recovery without an extension`,async()=>{
 const output=await runSearchFixture(false,false,false,source);
 assert.deepEqual(output.blocked,source==='hilton'?{code:'HOTEL_BROWSER_SETUP_REQUIRED'}:{code:'PRICING_UNAVAILABLE',step:source+'-search-unimplemented'});
 assert.deepEqual(output.events,[]);
 assert.equal(output.recoveryCalls,0);assert.equal(output.credentialCalls,0);
 assert.equal(output.browserLaunches,0);assert.equal(output.openBrowsers,0);
 assert.equal(output.accountReads,0);assert.equal(output.profileEnsures,0);assert.equal(output.connectionReads,source==='hilton'?1:0);assert.equal(output.boundConnectionReads,0);assert.equal(output.hostCalls,0);
});


for(const cacheChange of ['old-version','malformed-mixed-fees','shifted-mixed-dates'])test(`room cache ${cacheChange} is rejected and refetched before rendering`,async()=>{
 const output=await runSearchFixture(false,false,false,'ihg',cacheChange);
 assert.equal(output.events.filter(event=>event==='hotel-search').length,1,'valid summary cache remains reusable');
 assert.equal(output.events.filter(event=>event==='room-loaded').length,2,'incompatible or invalid room cache must trigger a fresh room read');
 assert.equal(output.expanded?.cached,true);assert.equal(output.expanded?.hotels[0]?.roomsCached,false);
 assert.equal(output.expanded?.hotels[0]?.rooms?.[0]?.cashPoints,undefined);
 assert.equal(output.expanded?.hotels[0]?.rooms?.[0]?.cashRefundable?.stayTotalWithTaxes,280);
 assert.equal(output.openBrowsers,0);assert.equal(output.openPages,0);assert.equal(output.credentialCalls,0);
});
