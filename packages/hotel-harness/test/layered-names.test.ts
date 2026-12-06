import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layerJSON,renderLayer } from '../src/layers/render.js';
import { card,hotelPage,layerFixture,roomPage } from './fixtures/layers.js';

const failure=(sections:Awaited<ReturnType<ReturnType<typeof layerFixture>['open']>>)=>sections[0]!.failure;

test('identical names select by their page-given qualifier, or not at all',async t=>{
 const f=layerFixture(t);
 f.pages.search={hotels:[card('Holiday Inn','1 Bay St'),card('Holiday Inn','9 Port Rd'),card('Twin','2 Elm St'),card('Twin','2 Elm St')],coverage:'4 cards.'};
 const searched=await f.search();
 const text=renderLayer('search',searched);
 assert.match(text,/- Holiday Inn — 1 Bay St \| 1 Bay St/);
 assert.match(text,/- Twin — 2 Elm St \(cannot be told apart; not selectable\)/);
 assert.doesNotMatch(JSON.stringify(layerJSON('search',searched)),/"ref"/,'private records are not in ordinary JSON');
 assert.match(text,/Next: npm run hotel -- open --source ihg --profile synthetic --query '\{.*\}' --hotels '\[\{"source":"ihg","hotel":"Holiday Inn — 1 Bay St"\}\]'/);
 const opened=await f.open(['  holiday   INN — 9 Port Rd ']);
 assert.equal(f.calls.at(-1)!.input.hotels[0].location,'9 Port Rd');
 assert.equal((opened[0]!.parts[0]!.result as any)[0].hotel,'Holiday Inn — 9 Port Rd');
 assert.equal(failure(await f.open(['Holiday Inn']))?.code,'UNKNOWN_HOTEL');
 assert.equal(failure(await f.open(['Twin — 2 Elm St']))?.code,'NAME_AMBIGUOUS');
 f.pages.open=()=>[hotelPage(['King'])];await f.open(['Holiday Inn — 1 Bay St']);
 f.pages.rooms=()=>[roomPage([{label:'Flexible',qualifier:'Member; cash'},{label:'Flexible',qualifier:'Member; points'}])];
 await f.rooms([{hotel:'Holiday Inn — 1 Bay St',room:'King'}]);
 f.pages.rooms=()=>[{...roomPage([{label:'Flexible',qualifier:'Member; cash'},{label:'Flexible',qualifier:'Member; points'}]),verified:['No deeper read exists on this site.']}];
 const verified=await f.rooms([{hotel:'Holiday Inn — 1 Bay St',room:'King',verify:['Flexible [Member; points]']}]);
 assert.equal(f.calls.at(-1)!.input.rooms[0].verify[0].qualifier,'Member; points');
 assert.match(renderLayer('rooms',verified),/Verify Flexible \[Member; points\]: No deeper read exists on this site\./);
});

test('unknown names fail validation before any page loads',async t=>{
 const f=layerFixture(t);
 await f.search();await f.open(['Alpha']);await f.rooms([{hotel:'Alpha',room:'King'}]);
 const calls=f.calls.length;
 const unknown=failure(await f.open(['Alpha','Alph']));
 assert.equal(unknown?.code,'UNKNOWN_HOTEL');assert.match(unknown!.message,/"Alph" is not listed in the saved IHG search for this query/);
 // The requested name is also carried as data, apart from the sentence.
 assert.deepEqual(unknown!.subject,{name:'Alph'});
 assert.equal(failure(await f.rooms([{hotel:'Alpha',room:'Queen'}]))?.code,'UNKNOWN_ROOM');
 assert.equal(failure(await f.rooms([{hotel:'Alpha',room:'King',verify:['Flexible','Prepaid']}]))?.code,'UNKNOWN_RATE');
 assert.equal(f.calls.length,calls);
});

test('a missing or expired parent names the command to repeat',async t=>{
 const f=layerFixture(t);
 const first=failure(await f.open(['Alpha']));
 assert.equal(first?.code,'SEARCH_FIRST');
 assert.match(first!.message,/Run: npm run hotel -- search --source ihg --profile synthetic --destination 'Synthetic City' --check-in 2099-11-23 --check-out 2099-11-26 --adults 2 --currency USD --payments cash,points$/);
 assert.equal(first!.subject,undefined);
 await f.search();
 const unopened=failure(await f.rooms([{hotel:'Alpha',room:'King'}]));
 assert.equal(unopened?.code,'OPEN_FIRST');assert.deepEqual(unopened!.subject,{hotel:'Alpha'});
 await f.open(['Alpha']);
 const unread=failure(await f.rooms([{hotel:'Alpha',room:'King',verify:['Flexible']}]));
 assert.equal(unread?.code,'ROOMS_FIRST');assert.deepEqual(unread!.subject,{hotel:'Alpha',room:'King'});
 // The JSON a reader gets carries the item as data; the command line stays only in the sentence.
 const json=layerJSON('rooms',await f.rooms([{hotel:'Alpha',room:'King',verify:['Flexible']}])).sections[0].failure;
 assert.deepEqual(Object.keys(json).sort(),['code','message','subject']);
 assert.equal(JSON.stringify({...json,message:undefined}).includes('npm run'),false);
 assert.equal(failure(await f.rooms([{hotel:'Beta',room:'King'}]))?.code,'OPEN_FIRST');
 f.advance(61);
 assert.equal(failure(await f.open(['Alpha']))?.code,'SEARCH_FIRST');
 assert.equal(failure(await f.rooms([{hotel:'Alpha',room:'King'}]))?.code,'OPEN_FIRST');
 assert.deepEqual(f.calls.map(call=>call.command),['search','open']);
});

test('a section failure carries a fixed code and step, the provider\'s offered choices as data, and never an exception\'s own text',async t=>{
 const {HotelError}=await import('../src/errors.js');
 const f=layerFixture(t);
 const ambiguous=new HotelError('DESTINATION_AMBIGUOUS','ihg-layer-destination');
 ambiguous.choices=['Miami, FL, USA','Miami Beach, FL, USA'];ambiguous.message+=' Offered choices: Miami, FL, USA | Miami Beach, FL, USA.';
 f.pages.fail=ambiguous;
 const section=layerJSON('search',await f.search()).sections[0];
 assert.deepEqual({...section.failure,message:undefined},{code:'DESTINATION_AMBIGUOUS',message:undefined,step:'ihg-layer-destination',choices:['Miami, FL, USA','Miami Beach, FL, USA']});
 // Anything that is not one of the utility's own errors is BROWSER_ERROR with its fixed sentence.
 f.pages.fail=new Error('boom: token=abc at /private/var/x.ts:12 (see ~/Library/logs/run.log)');
 const unknown=layerJSON('search',await f.search({refresh:true})).sections[0].failure;
 assert.deepEqual(unknown,{code:'BROWSER_ERROR',message:'The browser operation failed. Check that Google Chrome is installed and the profile is not open elsewhere.'});
 // A step outside its closed grammar is dropped, never passed on.
 f.pages.fail=new HotelError('SITE_CHANGED','hilton-account-/private/var/x.ts');
 assert.deepEqual(Object.keys(layerJSON('search',await f.search({refresh:true})).sections[0].failure).sort(),['code','message']);
});

test('a room or rate name failure says which hotel, and which room, it belongs to',async t=>{
 const f=layerFixture(t);
 await f.search();
 f.pages.open=hotels=>hotels.map(()=>hotelPage(['King','Twin','Twin']));
 await f.open(['Alpha','Beta']);
 // The same unknown room name at two hotels: two distinguishable failures.
 const alpha=failure(await f.rooms([{hotel:'Alpha',room:'Queen'}])),beta=failure(await f.rooms([{hotel:'Beta',room:'Queen'}]));
 assert.deepEqual([alpha?.code,beta?.code],['UNKNOWN_ROOM','UNKNOWN_ROOM']);
 assert.deepEqual(alpha!.subject,{hotel:'Alpha',name:'Queen'});
 assert.deepEqual(beta!.subject,{hotel:'Beta',name:'Queen'});
 assert.notDeepEqual(alpha!.subject,beta!.subject);
 // In one request naming both hotels, the failure names the hotel whose room is not listed.
 const mixed=failure(await f.rooms([{hotel:'Alpha',room:'King'},{hotel:'Beta',room:'Queen'}]));
 assert.deepEqual(mixed!.subject,{hotel:'Beta',name:'Queen'});
 // Room names that cannot be told apart, by hotel.
 const twin=failure(await f.rooms([{hotel:'Beta',room:'Twin'}]));
 assert.equal(twin?.code,'NAME_AMBIGUOUS');assert.deepEqual(twin!.subject,{hotel:'Beta',name:'Twin'});
 // A rate label, by hotel and room.
 await f.rooms([{hotel:'Alpha',room:'King'}]);await f.rooms([{hotel:'Beta',room:'King'}]);
 const rateAlpha=failure(await f.rooms([{hotel:'Alpha',room:'King',verify:['Prepaid']}])),rateBeta=failure(await f.rooms([{hotel:'Beta',room:'King',verify:['Prepaid']}]));
 assert.deepEqual([rateAlpha?.code,rateBeta?.code],['UNKNOWN_RATE','UNKNOWN_RATE']);
 assert.deepEqual(rateAlpha!.subject,{hotel:'Alpha',room:'King',name:'Prepaid'});
 assert.deepEqual(rateBeta!.subject,{hotel:'Beta',room:'King',name:'Prepaid'});
 // A hotel name has no containing item; the JSON carries each subject unchanged.
 assert.deepEqual(failure(await f.open(['Gamma']))!.subject,{name:'Gamma'});
 assert.deepEqual(layerJSON('rooms',await f.rooms([{hotel:'Beta',room:'Queen'}])).sections[0].failure.subject,{hotel:'Beta',name:'Queen'});
});
