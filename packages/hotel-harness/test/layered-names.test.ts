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
 assert.equal(failure(await f.rooms([{hotel:'Alpha',room:'Queen'}]))?.code,'UNKNOWN_ROOM');
 assert.equal(failure(await f.rooms([{hotel:'Alpha',room:'King',verify:['Flexible','Prepaid']}]))?.code,'UNKNOWN_RATE');
 assert.equal(f.calls.length,calls);
});

test('a missing or expired parent names the command to repeat',async t=>{
 const f=layerFixture(t);
 const first=failure(await f.open(['Alpha']));
 assert.equal(first?.code,'SEARCH_FIRST');
 assert.match(first!.message,/Run: npm run hotel -- search --source ihg --profile synthetic --destination 'Synthetic City' --check-in 2099-11-23 --check-out 2099-11-26 --adults 2 --currency USD --payments cash,points$/);
 await f.search();
 assert.equal(failure(await f.rooms([{hotel:'Alpha',room:'King'}]))?.code,'OPEN_FIRST');
 await f.open(['Alpha']);
 assert.equal(failure(await f.rooms([{hotel:'Alpha',room:'King',verify:['Flexible']}]))?.code,'ROOMS_FIRST');
 assert.equal(failure(await f.rooms([{hotel:'Beta',room:'King'}]))?.code,'OPEN_FIRST');
 f.advance(61);
 assert.equal(failure(await f.open(['Alpha']))?.code,'SEARCH_FIRST');
 assert.equal(failure(await f.rooms([{hotel:'Alpha',room:'King'}]))?.code,'OPEN_FIRST');
 assert.deepEqual(f.calls.map(call=>call.command),['search','open']);
});

test('a section failure carries its task data apart from the sentence: the hotel of a room name, offered choices, never an exception\'s text',async t=>{
 const {HotelError}=await import('../src/errors.js');
 const f=layerFixture(t);
 await f.search();await f.open(['Alpha','Beta']);
 assert.deepEqual(failure(await f.rooms([{hotel:'Alpha',room:'Queen'}]))!.subject,{hotel:'Alpha',name:'Queen'});
 assert.deepEqual(failure(await f.rooms([{hotel:'Beta',room:'Queen'}]))!.subject,{hotel:'Beta',name:'Queen'});
 f.pages.fail=Object.assign(new HotelError('DESTINATION_AMBIGUOUS','ihg-layer-destination'),{choices:['Miami, FL, USA','Miami Beach, FL, USA']});
 assert.deepEqual(failure(await f.search({refresh:true}))!.choices,['Miami, FL, USA','Miami Beach, FL, USA']);
 f.pages.fail=new Error('boom at /private/var/x.ts:12');
 assert.deepEqual(failure(await f.search({refresh:true})),{code:'BROWSER_ERROR',message:'The browser operation failed. Check that Google Chrome is installed and the profile is not open elsewhere.',step:undefined});
});
