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
    export function readHotelConnection(){throw new Error('Unexpected public connection');}
    export function hasHotelConnection(){state.connectionReads++;return state.extension;}
    export function readBoundHotelConnection(){state.boundConnectionReads++;throw new HotelError('HOTEL_ACCOUNT_CONNECT_REQUIRED');}
    export function hotelBrowserError(error){return error instanceof HotelError?error:new HotelError('BROWSER_ERROR');}
    export async function connectHotelBrowser(){throw new Error('Unexpected browser account operation');}
   `,
   './ihg-browser-account.js':`
    import {state} from 'hotel-fixture-state';
    const route={version:1,source:'ihg',profile:'fixture',transport:{source:'hilton',profile:'fixture'}};
    export function readIhgOrdinaryRoute(){state.connectionReads++;return structuredClone(route);}
    export function readBoundIhgOrdinaryConnection(){state.boundConnectionReads++;return {route:structuredClone(route),connection:{version:2,source:'hilton',profile:'fixture',port:1,token:'synthetic',extensionId:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',extensionDirectory:'extension'},binding:{version:1,source:'ihg',profile:'fixture',transport:{source:'hilton',profile:'fixture',extensionId:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'},salt:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',identityDigest:'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',installationId:'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',establishedAt:1}};}
    export function assertIhgOrdinaryContext(profile,expected){if(JSON.stringify(readBoundIhgOrdinaryConnection(profile))!==JSON.stringify(expected))throw new Error('Unexpected IHG context change');}
    export async function connectIhgOrdinaryBrowser(){throw new Error('Unexpected IHG account operation');}
    export function hasIhgRecoverySuppression(){return false;}
    export function ihgRecoverySuppressed(){return false;}
    export async function retainIhgRecoverySuppression(){throw new Error('Unexpected recovery suppression');}
   `,
   './recovery.js':`import {state} from 'hotel-fixture-state';import {withHotelRecovery as realRecovery,withIhgRecovery as realIhgRecovery,recoverHotel as realRecover} from ${JSON.stringify(recovery)};export async function withIhgRecovery(...args){state.recoveryCalls++;return realIhgRecovery(...args);}export async function withHotelRecovery(...args){state.recoveryCalls++;return realRecovery(...args);}export async function recoverHotel(...args){state.recoveryCalls++;return realRecover(...args);}`,
   '../../browser-extension/src/hotel/host.js':`import {state} from 'hotel-fixture-state';export class HotelHostError extends Error {} export async function createHotelHost(){state.hostCalls++;throw new Error('Unexpected ordinary-browser operation');}`,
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
    export function credentialStoreUnavailable(){return undefined;} export async function hotelCredentials(){state.credentialCalls++;throw new Error('Unexpected credential operation');}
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
   if(true){let blocked;try{await searchHotels(query);}catch(error){blocked={code:error.code,step:error.step};}process.stdout.write(JSON.stringify({blocked,events:state.events,credentialCalls:state.credentialCalls,openBrowsers:state.openBrowsers,recoveryCalls:state.recoveryCalls,browserLaunches:state.browserLaunches,accountReads:state.accountReads,profileEnsures:state.profileEnsures,connectionReads:state.connectionReads,boundConnectionReads:state.boundConnectionReads,hostCalls:state.hostCalls}));}
  `;
  await build({stdin:{contents:driver,resolveDir:path.dirname(entry),sourcefile:'room-account-check-fixture.ts',loader:'ts'},outfile,bundle:true,platform:'node',format:'esm',logLevel:'silent',plugins:[{
   name:'synthetic-hotel-boundaries',setup(b){
    b.onResolve({filter:/.*/},args=>{
     if(args.path===errors)return {path:errors,namespace:'file'};
     if(args.path===recovery)return {path:recovery,namespace:'file'};
     const canonical=args.path.endsWith('/browser-extension/src/hotel/host.js')?'../../browser-extension/src/hotel/host.js':args.path;
     if(Object.hasOwn(fixtures,canonical))return {path:canonical,namespace:'fixture'};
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

test('IHG ordinary search resolves its explicit route and binding before browser host creation',async()=>{
 const output=await runSearchFixture(false);
 assert.deepEqual(output.blocked,{code:'BROWSER_ERROR'});
 assert.equal(output.recoveryCalls,1);assert.equal(output.credentialCalls,0);assert.equal(output.browserLaunches,0);assert.equal(output.accountReads,0);
 assert.equal(output.profileEnsures,2);assert.equal(output.connectionReads,2);assert.equal(output.boundConnectionReads,3);assert.equal(output.hostCalls,1);
 assert.deepEqual(output.events,[]);
});

test('configured but unbound Hilton ordinary-browser search requires account attachment before browser or Keychain recovery',async()=>{
 const output=await runSearchFixture(false,false,true);
 assert.deepEqual(output.blocked,{code:'HOTEL_ACCOUNT_CONNECT_REQUIRED'});
 assert.deepEqual(output.events,[]);assert.equal(output.openBrowsers,0);assert.equal(output.credentialCalls,0);
 assert.equal(output.recoveryCalls,0);assert.equal(output.browserLaunches,0);assert.equal(output.accountReads,0);assert.equal(output.profileEnsures,1);assert.equal(output.connectionReads,1);assert.equal(output.boundConnectionReads,1);assert.equal(output.hostCalls,0);
});


for(const source of ['hilton'] as const)test(`${source} search refusal stops before account, cache, browser or credential recovery without an extension`,async()=>{
 const output=await runSearchFixture(false,false,false,source);
 assert.deepEqual(output.blocked,{code:'HOTEL_BROWSER_SETUP_REQUIRED'});
 assert.deepEqual(output.events,[]);
 assert.equal(output.recoveryCalls,0);assert.equal(output.credentialCalls,0);
 assert.equal(output.browserLaunches,0);assert.equal(output.openBrowsers,0);
 assert.equal(output.accountReads,0);assert.equal(output.profileEnsures,0);assert.equal(output.connectionReads,source==='hilton'?1:0);assert.equal(output.boundConnectionReads,0);assert.equal(output.hostCalls,0);
});
