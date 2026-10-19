import type {Method} from '../../src/hotel/connector/contract.js';
export const id = '1'.repeat(32), salt = 'a'.repeat(64);
export const owner = {clientId: '2'.repeat(32), operationId: '3'.repeat(32), epoch: '4'.repeat(32)};
export const handle = (kind: string) => ({kind, id});
const document = handle('document'), node = handle('node'), tab = handle('tab'), result = handle('private-result');
const ack = {acknowledged: true}, evidence = {complete: true, limit: null};
const tabState = {tab, document, route: 'marriott.home', ready: 'complete', owned: true};
const state = {state: 'active', deadline: 1000000, creationStopped: false};
const dom = {document, rows: [{text: 'Sample hotel', node}], visitedNodes: 50, ...evidence};
const observation = {result, capturedAt: 10001, salt, structure: [], public: [], identities: [], facts: [], ...evidence};
const effect = {document, node, authority: 'marriott.rate-expand', actionId: id, guards: []};
const action = {document, actionId: id, effect: 'performed'};
const read = {document, authority: 'marriott.catalog', selectors: ['.property-card']};
/** One complete valid request/result pair for every primitive, curated independently
 * from the schema so missing methods or changed contracts fail the matrix test. */
export const wireFixtures: Record<Method, {provider: 'hilton' | 'ihg' | 'marriott'; params: unknown; result: unknown}> = {
    'operation.open': {provider:'marriott', params:{provider:'marriott', purpose:'search'}, result:{owner, resumeProof:salt, deadline:1000000}},
    'operation.resume': {provider:'marriott', params:{resumeProof:salt}, result:state},
    'operation.state': {provider:'marriott', params:{}, result:state},
    'operation.cancel': {provider:'marriott', params:{}, result:{cancelled:true, effects:'unknown', cleanup:'pending'}},
    'operation.close': {provider:'marriott', params:{}, result:{closed:true, cleanup:'complete'}},
    'tab.create': {provider:'marriott', params:{route:'marriott.home', href:'https://www.marriott.com/', intentId:id}, result:tabState},
    'tab.navigate': {provider:'marriott', params:{tab, route:'marriott.home', href:'https://www.marriott.com/', actionId:id}, result:tabState},
    'tab.state': {provider:'marriott', params:{tab}, result:tabState},
    'tab.wait': {provider:'marriott', params:{tab, ready:'complete'}, result:tabState},
    'tab.retain': {provider:'ihg', params:{tab, purpose:'ihg-anchor'}, result:{resource:handle('retained-resource')}},
    'tab.adopt': {provider:'ihg', params:{resource:handle('retained-resource'), purpose:'ihg-anchor'}, result:{...tabState,route:'ihg.home'}},
    'tab.close': {provider:'marriott', params:{tab}, result:{confirmed:true}},
    'destination.observe': {provider:'marriott',params:{document},result:{document,rawChanged:true,normalizedEqual:true,nodeReplaced:false,catalog:'dismissed'}},
    'url.observe': {provider:'marriott', params:{document,source:'current-document'}, result:{document,url:handle('private-url'),route:'marriott.search',public:[{key:'roomCount',value:'1'}],...evidence}},
    'url.transform': {provider:'marriott', params:{document,url:handle('private-url'),recipe:'marriott.requested-stay',input:{destination:'Miami',checkIn:'2026-11-23',checkOut:'2026-11-25',adults:2}}, result:{document,url:handle('private-url'),route:'marriott.search',public:[{key:'roomCount',value:'1'}],...evidence}},
    'url.compare': {provider:'marriott', params:{document,url:handle('private-url'),recipe:'marriott.results-presentation'}, result:{document,relation:'equivalent'}},
    'url.navigate': {provider:'marriott', params:{document,url:handle('private-url'),tab,recipe:'marriott.requested-results',actionId:id}, result:action},
    'document.probe': {provider:'marriott', params:{document, facts:['document.ready']}, result:{document,facts:[{id:'document.ready',value:'complete'}],visitedNodes:1,...evidence}},
    'dom.read': {provider:'marriott', params:{document, selector:'h1,h2', fields:['text','tag','attributes'], attributeNames:['data-testid'], limit:10}, result:{document, rows:[{tag:'h1', visible:true, text:'Results', attributes:[{name:'data-testid', value:'title'}]}], total:1, visitedNodes:1, ...evidence}},
    'document.extract': {provider:'marriott', params:{...read,fields:['text','node']}, result:dom},
    'document.snapshot': {provider:'marriott', params:read, result:dom},
    'dom.scroll': {provider:'marriott', params:{document, node, actionId:id, block:'center'}, result:action},
    'dom.click': {provider:'marriott', params:{document, node, actionId:id}, result:{...action, clicked:true, documentSame:true, urlChanged:false}},
    'document.scroll': {provider:'marriott', params:{...effect,authority:'marriott.catalog',block:'end'}, result:action},
    'document.wait': {provider:'marriott', params:{...read,state:'visible'}, result:{matched:true,...evidence}},
    'sdk.read': {provider:'ihg', params:{document,salt,operation:'ihg.configuration'}, result:observation},
    // userDetails carries the bound member identity: its observation holds exactly that digest.
    'fetch.read': {provider:'marriott', params:{document,salt,endpoint:'marriott.identity',input:{}}, result:{...observation,identities:[{id:'marriott.member',digest:salt,shape:'valid'}]}},
    'network.observe': {provider:'hilton', params:{document,endpoint:'hilton.login-observer'}, result:{observer:handle('observer'),expiresAt:20000}},
    'network.read': {provider:'hilton', params:{observer:handle('observer')}, result:{facts:[],result:null,...evidence}},
    'network.stop': {provider:'hilton', params:{observer:handle('observer')}, result:ack},
    'private.prove': {provider:'marriott', params:{result}, result:observation},
    'private.release': {provider:'hilton', params:{result}, result:ack},
    'public.click': {provider:'marriott', params:effect, result:action},
    'public.fill': {provider:'marriott', params:{...effect,authority:'marriott.destination',value:'Miami'}, result:action},
    'human.wait': {provider:'marriott', params:{tab,purpose:'sign-in'}, result:{ended:'completed'}},
    'credentials.submit': {provider:'marriott', params:{document,ticket:handle('credential-ticket'),actionId:id,expiresAt:20000,recipe:'marriott.sign-in'}, result:{actionId:id,mechanical:'submitted',receiptId:id}},
};
export const ihgOfferInput = {products:[{productCode:'SR',guestCounts:[{otaCode:'AQC10',count:2},{otaCode:'AQC8',count:0}],startDate:'2026-11-23',endDate:'2026-11-25',quantity:1}],startDate:'2026-11-23',endDate:'2026-11-25',hotelMnemonics:['MIAIC'],rates:{ratePlanCodes:[{internal:'IVANI'}]},options:{disabilityMode:'ACCESSIBLE_AND_NON_ACCESSIBLE',returnAdditionalRatePlanDescriptions:true,includePackageDetails:true,includeTaxDetails:true}};
export const hiltonShopInput = {arrivalDate:'2026-11-23',departureDate:'2026-11-25',ctyhocn:'MIAMBHH',language:'en',numAdults:2,numChildren:0,numRooms:1,displayCurrency:'USD',specialRates:{hhonors:false},knownGuest:true,modifyingReservation:false,childAges:null,adjoiningRoomStay:false};
