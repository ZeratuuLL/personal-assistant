import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { RoomOption } from '../src/providers/ihg/types.js';
import type { HotelResult } from '../src/types.js';

interface FixtureResult {
 blocked?:{code:string;step?:string};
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

   `,
   './browser-connection.js':`
    import {state} from 'hotel-fixture-state';import {HotelError} from ${JSON.stringify(errors)};
    export function assertHotelBrowserSource(source){if(source!=='hilton')throw new HotelError('HOTEL_BROWSER_UNSUPPORTED');}
    const unexpected=()=>{throw new Error('Unexpected persisted-state operation');};
    export const establishHotelBrowserBinding=unexpected,clearHiltonRecoverySuppression=unexpected,hotelConnectionRoot=unexpected,readHotelBrowserBinding=unexpected,readHotelBrowserSettings=unexpected;
    export function readHotelConnection(){throw new Error('Unexpected public connection');}
    export function hasHotelConnection(){state.connectionReads++;return state.extension;}
    export function readBoundHotelConnection(){state.boundConnectionReads++;throw new HotelError('HOTEL_ACCOUNT_CONNECT_REQUIRED');}
    export function hotelBrowserError(error){return error instanceof HotelError?error:new HotelError('BROWSER_ERROR');}
    export async function setupHotelBrowser(){throw new Error('Unexpected browser setup');}
    export async function openHotelBrowser(){throw new Error('Unexpected browser open');}
   `,
   'ihg-account':`
    import {state} from 'hotel-fixture-state';
    const route={version:1,source:'ihg',profile:'fixture',transport:{source:'hilton',profile:'fixture'}};
    export const ihgAccount={};
    export async function withIhgRecovery(profile,work){state.recoveryCalls++;return work(readBoundIhgOrdinaryConnection(),new AbortController().signal);}
    export function readIhgOrdinaryRoute(){state.connectionReads++;return structuredClone(route);}
    export function readBoundIhgOrdinaryConnection(){state.boundConnectionReads++;return {route:structuredClone(route),connection:{version:2,source:'hilton',profile:'fixture',port:1,token:'synthetic',extensionId:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',extensionDirectory:'extension'},binding:{version:1,source:'ihg',profile:'fixture',transport:{source:'hilton',profile:'fixture',extensionId:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'},salt:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',identityDigest:'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',installationId:'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',establishedAt:1}};}
    export function assertIhgOrdinaryContext(profile,expected){if(JSON.stringify(readBoundIhgOrdinaryConnection(profile))!==JSON.stringify(expected))throw new Error('Unexpected IHG context change');}
    export async function connectIhgOrdinaryBrowser(){throw new Error('Unexpected IHG account operation');}
    export function hasIhgRecoverySuppression(){return false;}
    export function ihgRecoverySuppressed(){return false;}
    export async function retainIhgRecoverySuppression(){throw new Error('Unexpected recovery suppression');}
   `,
   './recovery.js':`import {state} from 'hotel-fixture-state';export async function recoverHotel(){state.recoveryCalls++;throw Error('Unexpected credential recovery');}`,
   '../../browser-extension/src/hotel/host.js':`import {state} from 'hotel-fixture-state';export class HotelHostError extends Error {} export async function createHotelHost(){state.hostCalls++;throw new Error('Unexpected ordinary-browser operation');}`,
   './session.js':`
    import fs from 'node:fs';import path from 'node:path';
    import {state} from 'hotel-fixture-state';
    import {HotelError} from ${JSON.stringify(errors)};export {HotelError};
    export function validate(source,profile){if(!['ihg','hilton','marriott'].includes(source)||profile!=='fixture')throw new HotelError('INVALID_INPUT');}
    export class Sessions {
     ensure(source,profile){state.profileEnsures++;validate(source,profile);const directory=path.join(state.root,source,profile);fs.mkdirSync(directory,{recursive:true,mode:0o700});return directory;}
     async locked(source,profile,work){return work(this.ensure(source,profile));}
    }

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
     const resolved=path.resolve(args.resolveDir,args.path),base=path.resolve('packages/hotel-harness/src');
     const canonical=args.path==='hotel-fixture-state'?args.path:args.path.endsWith('/browser-extension/src/hotel/host.js')?'../../browser-extension/src/hotel/host.js':[path.join(base,'providers/ihg/account.js'),path.join(base,'providers/ihg/state.js')].includes(resolved)?'ihg-account':path.dirname(resolved)===base?'./'+path.basename(resolved):'';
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
