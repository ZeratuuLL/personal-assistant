import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { HotelError } from '../src/errors.js';
import { layerCacheFile } from '../src/layers/cache.js';
import type { HotelPage,RoomPage } from '../src/layers/reader.js';
import { pageSeams,timedOutReason } from '../src/connector/page-budget.js';
import { layerArgs } from '../src/layers/request.js';
import { layerJSON,renderLayer } from '../src/layers/render.js';
import { card,hotelPage,layerFixture,layerQuery } from './fixtures/layers.js';

const live=(sections:Awaited<ReturnType<ReturnType<typeof layerFixture>['search']>>)=>sections[0]!.parts.map(part=>part.cached);

test('an identical request is answered from the cache; another list, payment or verify is a miss',async t=>{
 const f=layerFixture(t);
 assert.deepEqual(live(await f.search()),[false]);
 assert.deepEqual(live(await f.search()),[true]);
 assert.deepEqual(live(await f.search({queries:[{...layerQuery,payments:['cash']}]})),[false]);
 assert.deepEqual(live(await f.search({refresh:true})),[false]);
 assert.deepEqual(live(await f.open(['Alpha'])),[false]);
 assert.deepEqual(live(await f.open(['alpha'])),[true],'names are normalized in the key');
 assert.deepEqual(live(await f.open(['Alpha','Beta'])),[false]);
 assert.deepEqual(live(await f.open(['Beta','Alpha'])),[false]);
 assert.deepEqual(live(await f.rooms([{hotel:'Alpha',room:'King'}])),[false]);
 assert.deepEqual(live(await f.rooms([{hotel:'Alpha',room:'King'}])),[true]);
 assert.deepEqual(live(await f.rooms([{hotel:'Alpha',room:'King',verify:['Flexible']}])),[false]);
 assert.deepEqual(f.calls.map(call=>call.command),['search','search','search','open','open','open','rooms','rooms']);
 const saved=JSON.parse(fs.readFileSync(layerCacheFile(f.sessions,'ihg','synthetic'),'utf8'));
 assert.equal(fs.statSync(layerCacheFile(f.sessions,'ihg','synthetic')).mode&0o777,0o600);
 assert.ok(saved.entries.some((entry:any)=>entry.result.hotels?.[0]?.ref),'private records stay in the cache for the next level');
});

test('the 60 minutes run from the oldest observation and a read never renews them',async t=>{
 const f=layerFixture(t);
 f.pages.readMinutes=10;await f.search();f.pages.readMinutes=0;
 f.advance(40);assert.deepEqual(live(await f.search()),[true]);
 f.advance(9);assert.deepEqual(live(await f.search()),[true],'59 minutes after the read began');
 f.advance(2);assert.deepEqual(live(await f.search()),[false],'61 minutes after the read began, 51 after it ended');
});

test('nothing is written before the read (final proof and cleanup included) resolves, and a failed read writes nothing',async t=>{
 const f=layerFixture(t),file=layerCacheFile(f.sessions,'ihg','synthetic');
 await f.search();
 f.pages.fail=new HotelError('SIGNED_OUT');
 assert.equal((await f.open(['Alpha']))[0]!.failure?.code,'SIGNED_OUT');
 f.pages.fail=undefined;
 const original=f.pages.open;
 f.pages.open=hotels=>{assert.equal(fs.readFileSync(file,'utf8').includes('"command":"open"'),false);return original(hotels);};
 assert.deepEqual(live(await f.open(['Alpha'])),[false]);
 assert.deepEqual(live(await f.open(['Alpha'])),[true]);
});

test('the hotel information is extracted only after the provider read resolved, for every read hotel',async t=>{
 const f=layerFixture(t),order:string[]=[];
 await f.search();
 f.pages.open=hotels=>{order.push('read resolved');return hotels.map(()=>hotelPage(['King']));};
 f.pages.extract=async source=>{order.push('extract');return {status:'ok',text:'Valet $60',capturedAt:source.capturedAt};};
 const [section]=await f.open(['Alpha','Beta']);
 assert.deepEqual(order,['read resolved','extract','extract']);
 assert.deepEqual((section!.parts[0]!.result as HotelPage[]).map(page=>page.status==='read'&&page.information),[{text:'Valet $60'},{text:'Valet $60'}]);
});

test('an incomplete result is shown but not cached',async t=>{
 const f=layerFixture(t);
 f.pages.search={hotels:[card('Alpha'),{...card('Beta'),price:'not read'}],coverage:'1 of 2 cards read.'};
 await f.search();assert.deepEqual(live(await f.search()),[false]);
 f.pages.search={hotels:[card('Alpha'),{...card('Beta'),price:'no price shown'}],coverage:'2 of 2 cards read.'};
 await f.search();assert.deepEqual(live(await f.search()),[true]);
 f.pages.open=()=>[hotelPage(['King']),{status:'not read',reason:'page timeout'}];
 await f.open(['Alpha','Beta']);assert.deepEqual(live(await f.open(['Alpha','Beta'])),[false]);
 assert.deepEqual(live(await f.open(['Alpha'])),[true],'the read hotel is saved on its own');
 f.pages.open=()=>[hotelPage(['King'])];
 const extract=f.pages.extract;f.pages.extract=async()=>({status:'failed',reason:'CLI run failed'});
 await f.open(['Beta']);assert.deepEqual(live(await f.open(['Beta'])),[false]);
 f.pages.extract=extract;
 f.pages.rooms=()=>[{status:'not read',reason:'session ended'}];
 await f.rooms([{hotel:'Alpha',room:'King'}]);assert.deepEqual(live(await f.rooms([{hotel:'Alpha',room:'King'}])),[false]);
});

test('each provider has its own section; a failing provider does not stop the others',async t=>{
 const f=layerFixture(t);
 const sections=await f.run({command:'search',targets:[{source:'hilton',profile:'synthetic'},{source:'ihg',profile:'synthetic'}]});
 assert.deepEqual(sections.map(section=>[section.source,section.failure?.code,section.parts.length]),[['hilton','ACCESS_DENIED',0],['ihg',undefined,1]]);
 const usd=await f.run({command:'search',targets:[{source:'marriott',profile:'synthetic'},{source:'hilton',profile:'synthetic'},{source:'ihg',profile:'synthetic'}],queries:[{...layerQuery,currency:'EUR'}]});
 assert.deepEqual(usd.map(section=>section.failure?.code),['CURRENCY_UNSUPPORTED','CURRENCY_UNSUPPORTED','CURRENCY_UNSUPPORTED'],'no provider loads anything for another currency');
});

test('one slow hotel among three: it alone is not read, the retry names only it, and the next level uses the other two',async t=>{
 const f=layerFixture(t);
 f.pages.search={hotels:[card('Alpha'),card('Beta'),card('Gamma')],coverage:'3 of 3 cards read.'};
 await f.search();
 f.pages.open=hotels=>hotels.map(hotel=>hotel.name==='Beta'?{status:'not read',reason:'timed out: a page took over 20 s (HOTEL_PAGE_TIMEOUT)'}:hotelPage(['King']));
 const text=renderLayer('open',await f.open(['Alpha','Beta','Gamma']));
 assert.match(text,/Beta: not read \(timed out: a page took over 20 s/);
 assert.deepEqual(text.split('\n').filter(line=>line.startsWith('Retry: ')).map(line=>/--hotels '(.*)'$/.exec(line)?.[1]),['[{"source":"ihg","hotel":"Beta"}]']);
 assert.equal((await f.rooms([{hotel:'Gamma',room:'King'}]))[0]!.failure,undefined);
});

test('a verify keeps the saved rates, passes them to the deeper read, and expires with that listing',async t=>{
 const f=layerFixture(t);
 await f.search();await f.open(['Alpha']);await f.rooms([{hotel:'Alpha',room:'King'}]);
 f.advance(30);
 f.pages.rooms=()=>[{...f.calls.at(-1)!.input.rooms[0].listed,verified:['Deeper detail.']}];
 const verified=await f.rooms([{hotel:'Alpha',room:'King',verify:['Flexible']}]);
 const listed=f.calls.at(-1)!.input.rooms[0].listed;
 assert.deepEqual(listed.rates.map((rate:any)=>rate.label),['Flexible'],'the saved listing reaches the provider');
 const page=(verified[0]!.parts[0]!.result as RoomPage[])[0]!;
 assert.equal(page.listedAt,'2099-01-01T00:00:00.000Z');
 assert.match(renderLayer('rooms',verified),/Rates as listed at 2099-01-01T00:00:00\.000Z; the verify details below were read after that\.\n  Verify Flexible: Deeper detail\./);
 f.advance(29);assert.deepEqual(live(await f.rooms([{hotel:'Alpha',room:'King',verify:['Flexible']}])),[true]);
 f.advance(2);assert.deepEqual(live(await f.rooms([{hotel:'Alpha',room:'King',verify:['Flexible']}])),[],'61 minutes after the listing nothing is saved any more');
});

test('a pair whose requested mode was not read prints its rates but is not saved and is retried',async t=>{
 const f=layerFixture(t);
 await f.search();await f.open(['Alpha']);
 f.pages.rooms=()=>[{status:'read',summary:'1 rates (cash); points not read: the room page did not switch to points.',features:[],rates:[{label:'Flexible',amount:{amount:'$300',unit:'total',label:'as listed'}}],verified:[],complete:false}];
 const text=renderLayer('rooms',await f.rooms([{hotel:'Alpha',room:'King'}]));
 assert.match(text,/- Flexible \| \$300 total/);
 assert.match(text,/Retry: .*"hotel":"Alpha","room":"King"/);
 assert.deepEqual(live(await f.rooms([{hotel:'Alpha',room:'King'}])),[false]);
});

test('--page-timeout sets the page step; a timed-out item says so and its Retry asks for a longer one; other stays continue',async t=>{
 const step=pageSeams.stepMs;t.after(()=>{pageSeams.stepMs=step;});
 assert.equal(layerArgs('points',{source:['ihg'],profile:['synthetic'],'page-timeout':'30'}).pageTimeout,30);
 assert.throws(()=>layerArgs('points',{source:['ihg'],profile:['synthetic'],'page-timeout':'121'}),{code:'INVALID_INPUT'});
 const f=layerFixture(t);
 await f.search();
 f.pages.open=hotels=>hotels.map(hotel=>hotel.name==='Beta'?{status:'not read',reason:timedOutReason(),timedOut:true}:hotelPage(['King']));
 const text=renderLayer('open',await f.open(['Alpha','Beta'],{pageTimeout:30}));
 assert.equal(pageSeams.stepMs,30000);
 assert.match(text,/Beta: not read \(timed out: a page took over 30 s/);
 assert.match(text,/Retry: npm run hotel -- open --source ihg --profile synthetic --page-timeout 60 .*"hotel":"Beta"/);
 // At the maximum the repeat keeps 120 s and says it cannot be longer.
 const most=renderLayer('open',await f.open(['Alpha','Beta'],{pageTimeout:120}));
 assert.match(most,/--page-timeout 120 [^\n]*\n120 s is the maximum --page-timeout; a repeat can only use it again\./);
 pageSeams.stepMs=30000;
 // Flexible dates: the first stay times out, the second is still read.
 const later={...layerQuery,checkIn:'2099-11-24',checkOut:'2099-11-27'};
 Object.defineProperty(f.pages,'fail',{get:()=>f.calls.at(-1)!.input.query.checkIn==='2099-11-23'?new HotelError('HOTEL_PAGE_TIMEOUT'):undefined});
 const sections=await f.search({queries:[layerQuery,later],refresh:true});
 assert.deepEqual([sections[0]!.parts.length,sections[0]!.notRun,sections[0]!.timedOut],[1,[],[layerQuery]]);
 assert.match(renderLayer('search',sections),/Stay 2099-11-23 → 2099-11-26: timed out: a page took over 30 s[^]*Retry: npm run hotel -- search --source ihg --profile synthetic --page-timeout 60 --destination/);
 // The JSON result names the known code for the section, beside the stay that timed out and the stay that was read.
 const [reported]=layerJSON('search',sections).sections;
 assert.deepEqual([reported.failure.code,reported.timedOut,reported.parts.length,'late' in reported],['HOTEL_PAGE_TIMEOUT',[layerQuery],1,false]);
 assert.equal(sections[0]!.failure,undefined);assert.doesNotMatch(renderLayer('search',sections),/^HOTEL_PAGE_TIMEOUT:/m);
});
