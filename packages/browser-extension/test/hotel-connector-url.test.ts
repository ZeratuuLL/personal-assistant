import test from 'node:test';
import assert from 'node:assert/strict';
import {parseObservedUrl, equivalentObservedUrls, transformMarriottStay, ihgRedirectMatches} from '../src/hotel/connector/url-policy.js';
import {routeAllowed} from '../src/hotel/connector/security-registry.js';
import {primitiveFixture, searchURL, searchForm, salt, nodeFrom, actionId} from './fixtures/hotel-primitives.js';
import {marriottManagedValues} from '../src/hotel/providers/marriott/query.js';

const query = {destination: 'Miami', checkIn: '2026-11-23', checkOut: '2026-11-25', adults: 2};
const href = 'https://www.marriott.com/search/findHotels.mi?' + new URLSearchParams({'destinationAddress.destination': query.destination, ...marriottManagedValues(query)});
const opaque = '&opaque=a&opaque=b&encoded=hello+there&empty=&odd.name=%74oken%3Dprivate-canary';

// JSDOM has no navigation implementation. Replace only its Location backend;
// the actual serialized primitive still calls the ordinary Location API.
function navigationFixture(options: Parameters<typeof primitiveFixture>[0] = {}) {
    let hook = async () => {}, dispatches=0;
    const f=primitiveFixture({...options,navigate:async(_owner,tab,target,dispatch,deadline)=>{
        assert.equal(tab.id,f.tab.id);assert.equal(target.sourceHref,f.win.location.href);
        deadline.check();await hook();deadline.check();await dispatch(5);deadline.check();
    }});
    const destinations:string[]=[];
    const impl=Object.getOwnPropertySymbols(f.win.location).map(s=>(f.win.location as any)[s]).find(v=>v&&typeof v.assign==='function');
    assert.ok(impl);impl.assign=(value:string)=>{dispatches++;destinations.push(value);f.dom.reconfigure({url:value});};
    return {...f,setHook:(fn:()=>Promise<void>)=>{hook=fn},destinations,get dispatches(){return dispatches}};
}

test('R2 managed navigation consumes provenance once and replays only the original action acknowledgment', async t => {
    const f=navigationFixture({href:href+opaque});t.after(f.close);const document=await f.pin();
    const source=await f.execute('url.observe',{document,source:'current-document'});
    const target=await f.execute('url.transform',{document,url:source.url,recipe:'marriott.requested-stay',input:{...query,adults:3}});
    const params={document,url:target.url,tab:f.tab,recipe:'marriott.requested-results' as const,actionId:actionId()};
    await assert.rejects(f.execute('url.navigate',{...params,url:source.url}),(e:any)=>e.code==='unauthorized-action');
    await assert.rejects(f.execute('url.navigate',{...params,tab:f.addTab()}),(e:any)=>e.code==='unauthorized-action');
    const result=await f.execute('url.navigate',params);assert.equal(result.effect,'performed');
    assert.deepEqual(await f.execute('url.navigate',params),result);assert.equal(f.dispatches,1);
    assert.ok(f.destinations[0]!.endsWith(opaque));assert.equal(new URL(f.destinations[0]!).searchParams.get('numAdultsPerRoom'),'3');
    assert.doesNotMatch(JSON.stringify(result),/opaque|private-canary|https?:/);
    await assert.rejects(f.execute('url.navigate',{...params,actionId:actionId()}));
    await assert.rejects(f.execute('url.navigate',{...params,url:source.url}),(e:any)=>e.code==='effect-unknown');assert.equal(f.dispatches,1);
});

test('R2 navigation lost acknowledgment and cancellation cannot replay a consumed URL', async t => {
    for(const scenario of ['lost','cancelled']as const){
        let dispatches=0;
        const f=primitiveFixture({href,navigate:async(_o,_t,_target,dispatch,deadline)=>{
            if(scenario==='cancelled'){f.controller.abort();deadline.check();}
            await dispatch(5);throw Error('private lost acknowledgment');
        }});t.after(f.close);const document=await f.pin();
        const impl=Object.getOwnPropertySymbols(f.win.location).map(s=>(f.win.location as any)[s]).find(v=>v&&typeof v.assign==='function');
        impl.assign=()=>{dispatches++}; // browser retains source during an in-flight navigation
        const source=await f.execute('url.observe',{document,source:'current-document'});
        const target=await f.execute('url.transform',{document,url:source.url,recipe:'marriott.requested-stay',input:{...query,adults:3}});
        const params={document,url:target.url,tab:f.tab,recipe:'marriott.requested-results' as const,actionId:actionId()};
        await assert.rejects(f.execute('url.navigate',params),(e:any)=>e.code==='effect-unknown');
        await assert.rejects(f.execute('url.navigate',params));
        await assert.rejects(f.execute('url.navigate',{...params,actionId:actionId()}));
        assert.equal(dispatches,scenario==='lost'?1:0);
    }
});

test('R2 selected-link navigation rechecks the original node href pairing and private context atomically', async t => {
    const link='https://www.marriott.com/search/availabilityCalendar.mi?opaque=a&opaque=b';
    for(const change of ['none','remount','href','name','private','history','form','document','source']as const){
        const f=navigationFixture({href,html:'<article><button>JW Marriott Miami</button><a href="'+link+'">237 USD / Night</a></article>'});t.after(f.close);const document=await f.pin();
        const read=await f.execute('document.extract',{document,authority:'marriott.rate-link',selectors:['a'],fields:['node'],context:{kind:'marriott-rate',hotel:'JW Marriott Miami',amount:237}});
        const target=await f.execute('url.observe',{document,source:'marriott.rate-link',node:nodeFrom(read)});
        f.setHook(async()=>{
            const anchor=f.win.document.querySelector('a')!;
            if(change==='remount')anchor.replaceWith(anchor.cloneNode(true));
            if(change==='href')anchor.setAttribute('href',link+'&changed=1');
            if(change==='name')f.win.document.querySelector('button')!.textContent='Other Hotel';
            if(change==='private')anchor.className='member-offer';
            if(change==='history')anchor.setAttribute('data-testid','recent-stays');
            if(change==='form')f.win.document.querySelector('article')!.outerHTML='<form>'+f.win.document.querySelector('article')!.innerHTML+'</form>';
            if(change==='document')f.replaceDocument();
            if(change==='source')f.win.history.replaceState(null,'',href+'&opaque=changed');
        });
        const run=f.execute('url.navigate',{document,url:target.url,tab:f.tab,recipe:'marriott.selected-rate',actionId:actionId()});
        if(change==='none'){assert.equal((await run).effect,'performed');assert.deepEqual(f.destinations,[link]);}
        else{await assert.rejects(run,(e:any)=>e.code==='effect-unknown');assert.equal(f.dispatches,0,change);}
    }
});

const redirectInput={path:'hotelsearchresults',destination:'Miami',localeCode:'en',regionCode:'us',brandCode:'6c',checkInDate:'3',checkInMonthYear:'102026',checkOutDate:'5',checkOutMonthYear:'102026',numberOfAdults:'2',numberOfChildren:'0',numberOfRooms:'1',rateCode:'6CBARC',qRtP:'6CBARC',corporateNumber:'',_pmid:'',radius:'30',brands:'',sortOrder:''};
const redirectHref='https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Miami&qCiD=03&qCoD=5&qCiMy=102026&qCoMy=102026&qAdlt=2&qChld=0&qRms=1&qRtP=6CBARC&opaque=a&opaque=b';
test('R2 IHG redirect navigation requires every original request guard and preserves opaque segments', async t => {
    assert.equal(ihgRedirectMatches(parseObservedUrl('ihg.search',redirectHref)!,redirectInput),true);
    for(const key of ['qDest','qCiD','qCoD','qCiMy','qCoMy','qAdlt','qChld','qRms','qRtP'])for(const mode of ['missing','changed','duplicate']){
        const bad=new URL(redirectHref);if(mode==='missing')bad.searchParams.delete(key);if(mode==='changed')bad.searchParams.set(key,'wrong');if(mode==='duplicate')bad.searchParams.append(key,bad.searchParams.get(key)!);
        const parsed=parseObservedUrl('ihg.search',bad.href);assert.equal(parsed&&ihgRedirectMatches(parsed,redirectInput)||false,false,key+' '+mode);
    }
    for(const bad of [redirectHref.replace('qCiD=03','qCiD=003'),redirectHref+'&extra='+'a'.repeat(4096)])assert.equal(ihgRedirectMatches(parseObservedUrl('ihg.search',bad)!,redirectInput),false);
    const f=navigationFixture({provider:'ihg',href:'https://www.ihg.com/',html:''});t.after(f.close);const document=await f.pin();
    f.win.eval("window.APIGEE_ENDPOINT='https://apis.ihg.com/';window.APIGEE_APIKEY_VALUE='private-key';window.IHG_Page={Data:{brand:'6c',language:'en',country:'us',locale:'us/en'}}");
    f.win.fetch=async()=>new Response(JSON.stringify({redirectURL:redirectHref}),{headers:{'content-type':'application/json'}});
    const capture=await f.execute('fetch.read',{document,endpoint:'ihg.redirect',input:redirectInput,salt});
    const target=await f.execute('url.observe',{document,source:'ihg.redirect',result:capture.result});
    await f.execute('url.navigate',{document,url:target.url,tab:f.tab,recipe:'ihg.redirect-results',actionId:actionId()});assert.deepEqual(f.destinations,[redirectHref]);
});

// Reviewed provider source d30a7c4: query.ts and results-page.ts accept the
// numbered presentation. Expectations here are independent of those helpers.
test('R2 observed Marriott numbered fragments are bounded presentation, never constructed URL authority', () => {
    for (const [before, after] of [['', '#/1/'], ['#/1/', ''], ['#/1/', '#/1/'], ['#/12/', '#/345/'], ['', '#/0001/'], ['', '#/12345678901234567890/']]) {
        assert.ok(parseObservedUrl('marriott.search', href + before));
        assert.ok(parseObservedUrl('marriott.search', href + after));
        assert.equal(equivalentObservedUrls(href + before, href + after, 'marriott.search'), true);
    }
    for (const fragment of ['#/0/', '#/1/', '#/0001/', '#/12345678901234567890/']) {
        assert.equal(routeAllowed('marriott.search', href + fragment), false);
        assert.equal(transformMarriottStay(parseObservedUrl('marriott.search', href + fragment)!, query), null);
    }
    for (const fragment of ['#', '#/', '#//', '#/1', '#1/', '#/-1/', '#/+1/', '#/１/', '#/١/', '#/%31/', '#%2F1%2F', '#/1//', '#/1/x', '#/1/?x=1', '#/1/#']) {
        assert.equal(parseObservedUrl('marriott.search', href + fragment), null, fragment);
        assert.equal(equivalentObservedUrls(href + fragment, href + fragment, 'marriott.search'), false, fragment);
    }
    const atBound = href + '#/' + '0'.repeat(8192 - href.length - 3) + '/';
    assert.equal(atBound.length, 8192); assert.ok(parseObservedUrl('marriott.search', atBound));
    assert.equal(equivalentObservedUrls(href, atBound, 'marriott.search'), true);
    assert.equal(parseObservedUrl('marriott.search', atBound.replace('#/', '#/0')), null);
    for (const bad of [href.replace('www.marriott.com', 'other.example'), href.replace('findHotels', 'other'), href + '&fromDate=x', href + '&opaque=changed']) {
        assert.equal(equivalentObservedUrls(href, bad + '#/1/', 'marriott.search'), false);
    }
    for (const [route, url] of [['marriott.rooms', 'https://www.marriott.com/reservation/rateListMenu.mi?propertyCode=MIAAA'], ['ihg.search', 'https://www.ihg.com/hotels/us/en/find-hotels/hotel-search'] ] as const) {
        assert.equal(parseObservedUrl(route, url + '#/1/'), null);
    }
});

test('R2 numbered fragment pin preservation requires the same Chrome document and every URL guard', async t => {
    const f = primitiveFixture({href}); t.after(f.close); const document = await f.pin();
    const observed = await f.execute('url.observe', {document, source:'current-document'});
    for (const fragment of ['#/1/', '#/002/', '#/12345678901234567890/', '']) {
        f.win.history.replaceState(null, '', href + fragment);
        assert.deepEqual(await f.pin(), document);
        const read = await f.execute('url.observe', {document, source:'current-document'});
        assert.doesNotMatch(JSON.stringify(read), /#|12345678901234567890/);
    }
    f.win.history.replaceState(null, '', href + '#/1/'); f.replaceDocument();
    await assert.rejects(f.execute('url.compare', {document, url:observed.url, recipe:'marriott.results-presentation'}), (e:any) => e.code === 'document-changed');
    const g = primitiveFixture({href}); t.after(g.close); const gd = await g.pin();
    // A duplicated registered key and fragment on the same route path continue; leaving the path refuses.
    g.win.history.replaceState(null, '', href + '&fromDate=x#/1/');
    assert.ok(await g.execute('document.probe', {document:gd, facts:['document.ready']}));
    g.win.history.replaceState(null, '', '/search/other.mi');
    await assert.rejects(g.execute('document.probe', {document:gd, facts:['document.ready']}), (e:any) => e.code === 'document-changed');
});

test('4a observed URL authority preserves opaque duplicate segments but never widens constructed requests', () => {
    const value = parseObservedUrl('marriott.search', href + opaque)!;
    assert.ok(value); assert.equal(routeAllowed('marriott.search', href + opaque), false);
    assert.deepEqual(value.segments.filter(v => !v.public).map(v => v.raw), opaque.slice(1).split('&'));
    assert.doesNotMatch(JSON.stringify(value.public), /opaque|encoded|empty|odd.name|private-canary/);
    for (const suffix of ['&fromDate=x', '&%66romDate=x', '&view=list&view=list', '&view=grid', '#', '#fragment', '&bad=%FF', '&bad=%']) assert.equal(parseObservedUrl('marriott.search', href + suffix), null, suffix);
    for (const target of [href.replace('www.marriott.com', 'evil.example'), href.replace('www.marriott.com', 'user:password@www.marriott.com'), href.replace('findHotels', 'other'), href + '&x=' + 'a'.repeat(8192)]) assert.equal(parseObservedUrl('marriott.search', target), null);
    assert.ok(parseObservedUrl('marriott.search', 'https://www.marriott.com/search/findHotels.mi?' + Array.from({length: 128}, () => 'x=a').join('&')));
    assert.equal(parseObservedUrl('marriott.search', 'https://www.marriott.com/search/findHotels.mi?' + Array.from({length: 129}, () => 'x=a').join('&')), null);
});

test('4a managed stay transformation changes only registered values and retains all opaque bytes in original order', () => {
    const original = href + opaque;
    const changed = transformMarriottStay(parseObservedUrl('marriott.search', original)!, {...query, checkIn: '2026-12-02', checkOut: '2026-12-04', adults: 3})!;
    assert.ok(changed); assert.ok(changed.href.endsWith(opaque));
    assert.equal(new URL(changed.href).searchParams.get('fromDate'), '12/02/2026');
    assert.equal(new URL(changed.href).searchParams.get('numAdultsPerRoom'), '3');
    assert.equal(transformMarriottStay(parseObservedUrl('marriott.search', original)!, {...query, destination: 'Boston'}), null);
    assert.equal(transformMarriottStay(parseObservedUrl('marriott.search', original.replace('roomCount=1', 'roomCount=2'))!, query), null);
    assert.equal(transformMarriottStay(parseObservedUrl('marriott.search', original)!, {...query, checkOut: query.checkIn}), null);
});

test('4a equivalence recipes preserve ordered opaque multivalues and accept only reviewed presentations', () => {
    const original = href + opaque;
    const reversed = original.split('?')[0] + '?' + original.split('?')[1]!.split('&').filter(v => !v.startsWith('opaque=')).reverse().concat(['opaque=a', 'opaque=b']).join('&');
    assert.equal(equivalentObservedUrls(original, reversed + '&deviceType=desktop-web&view=list#/0/', 'marriott.search'), true);
    assert.equal(equivalentObservedUrls(original, original.replace('hello+there', 'hello%20there'), 'marriott.search'), true);
    for (const bad of [original.replace('opaque=a&opaque=b', 'opaque=b&opaque=a'), original.replace('private-canary', 'changed'), original + '&other=a', original.replace('numAdultsPerRoom=2', 'numAdultsPerRoom=1')]) assert.equal(equivalentObservedUrls(original, bad, 'marriott.search'), false);
    const ihg = 'https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Miami&x=a&x=b';
    assert.equal(equivalentObservedUrls(ihg, ihg + '&setPMCookies=true', 'ihg.search'), true);
    assert.equal(equivalentObservedUrls(ihg + '&setPMCookies=true', ihg, 'ihg.search'), false);
    for (const bad of ['false', 'TRUE', 'true&setPMCookies=true']) assert.equal(equivalentObservedUrls(ihg, ihg + '&setPMCookies=' + bad, 'ihg.search'), false);
});

test('2.7.2: IHG search and rooms accept added unregistered keys only; registered keys, path, origin and other providers stay strict', () => {
    const search = 'https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Miami&qCiD=23&qAdlt=2&x=a&x=b', rooms = search.replace('hotel-search', 'select-roomrate');
    for (const [route, base] of [['ihg.search', search], ['ihg.rooms', rooms]] as const) {
        for (const added of ['&qSrt=sBR', '&qSrt=sBR&other=1&other=2', '&setPMCookies=true&qSrt=sBR']) assert.equal(equivalentObservedUrls(base, base + added, route), true, route + added);
        for (const bad of [base.replace('qAdlt=2', 'qAdlt=1') + '&qSrt=sBR', base.replace('&qCiD=23', '') + '&qSrt=sBR', base + '&qAdlt=2&qSrt=sBR', base + '&qRms=1',
            base.replace('x=a&x=b', 'x=b&x=a') + '&qSrt=sBR', base.replace('&x=b', '') + '&qSrt=sBR', base.replace('/find-hotels/', '/find-hotels2/') + '&qSrt=sBR',
            base.replace('www.ihg.com', 'm.ihg.com') + '&qSrt=sBR', base + '&qSrt=%FF', base + '#top', base + '&long=' + 'a'.repeat(8192), base + '&' + Array.from({length: 130}, (_, i) => 'k' + i).join('&')])
            assert.equal(equivalentObservedUrls(base, bad, route), false, route + ' ' + bad.slice(0, 200));
        assert.equal(equivalentObservedUrls(base + '&qSrt=sBR', base, route), false, 'a removal is not an addition');
    }
    assert.equal(equivalentObservedUrls(href, href + '&qSrt=sBR', 'marriott.search'), false);
    const hilton = 'https://www.hilton.com/en/book/reservation/rooms/?ctyhocn=TPAHHHX&arrivalDate=2026-11-04&departureDate=2026-11-06&room1NumAdults=2&displayCurrency=USD';
    assert.equal(equivalentObservedUrls(hilton, hilton + '&qSrt=sBR', 'hilton.rooms'), false);
});

test('B4 equivalence requires an identical origin and path, not only a route parse', () => {
    const ihg = 'https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Miami&x=a';
    for (const [route, base] of [['marriott.search', href], ['ihg.search', ihg], ['ihg.rooms', ihg.replace('hotel-search', 'select-roomrate')]] as const) {
        const u = new URL(base);
        assert.equal(equivalentObservedUrls(base, base.split('?')[0] + '?' + base.split('?')[1]!.split('&').reverse().join('&'), route), true, route);
        for (const other of [base.replace(u.pathname, u.pathname + '/'), base.replace(u.pathname, u.pathname.toUpperCase()), base.replace(u.pathname, '/x' + u.pathname), base.replace(u.origin, u.origin.replace('www.', 'm.')), base.replace('https:', 'http:')])
            assert.equal(equivalentObservedUrls(base, other, route), false, route + ' ' + other);
    }
});

test('4a private URL handles bind source document and operation, expose no opaque data, and confer no fetch authority', async t => {
    const f = primitiveFixture({href: href + opaque}); t.after(f.close); const document = await f.pin();
    const result = await f.execute('url.observe', {document, source: 'current-document'});
    assert.equal(result.url.kind, 'private-url'); assert.equal(result.complete, true);
    assert.doesNotMatch(JSON.stringify(result), /opaque|private-canary|odd.name|hello/);
    const transformed = await f.execute('url.transform', {document, url: result.url, recipe: 'marriott.requested-stay', input: {...query, adults: 3}});
    assert.equal(transformed.public.find((v: any) => v.key === 'numAdultsPerRoom').value, '3');
    assert.equal((await f.execute('url.compare', {document, url: result.url, recipe: 'marriott.results-presentation'})).relation, 'equal');
    f.win.history.replaceState(null, '', href + opaque + '&view=list#/0/');
    assert.equal((await f.execute('url.compare', {document, url: result.url, recipe: 'marriott.results-presentation'})).relation, 'equivalent');
    await assert.rejects(f.execute('fetch.read', {document, endpoint: 'marriott.session', input: {url: result.url}, salt}), (e: any) => e.code === 'invalid-input');
    const other = await f.primitive.documentForTab(f.addTab(), f.context);
    await assert.rejects(f.execute('url.compare', {document: other, url: result.url, recipe: 'marriott.results-presentation'}), (e: any) => e.code === 'ownership-mismatch');
    f.replaceDocument();
    await assert.rejects(f.execute('url.observe', {document, source: 'current-document'}), (e: any) => e.code === 'document-changed');
});

test('4a same-Document rebase preserves write taint and original-node action rejection', async t => {
    const f = primitiveFixture({href: searchURL, html: searchForm}); t.after(f.close); const document = await f.pin();
    const read = () => f.execute('document.extract', {document, authority: 'marriott.destination', selectors: ['input'], fields: ['node']});
    const node = nodeFrom(await read());
    await f.execute('public.fill', {document, authority: 'marriott.destination', node, actionId: actionId(), guards: [], value: 'Boston'});
    f.win.history.replaceState(null, '', searchURL + '&view=list#/0/');
    assert.deepEqual(await f.pin(), document);
    assert.equal((await f.execute('document.extract', {document, authority: 'marriott.query-echo', selectors: ['input[name="destination"]'], fields: ['echo']})).rows.length, 0);
    f.win.document.querySelector('input')!.outerHTML = '<input type="text" id="destination" name="destination" value="Miami">';
    await assert.rejects(f.execute('public.fill', {document, authority: 'marriott.destination', node, actionId: actionId(), guards: [], value: 'Boston'}), (e: any) => e.code === 'node-replaced');
});

test('4a transforms and captured redirect handles refuse replaced Chrome documents even at identical URLs', async t => {
    const f = primitiveFixture({href}); t.after(f.close); const document = await f.pin();
    const observed = await f.execute('url.observe', {document, source: 'current-document'});
    f.replaceDocument();
    await assert.rejects(f.execute('url.transform', {document, url: observed.url, recipe: 'marriott.requested-stay', input: query}), (e: any) => e.code === 'document-changed');
    const ihg = primitiveFixture({provider: 'ihg', href: 'https://www.ihg.com/hotels/us/en/reservation', html: ''}); t.after(ihg.close); const idoc = await ihg.pin();
    ihg.win.eval("window.APIGEE_ENDPOINT='https://apis.ihg.com/';window.APIGEE_APIKEY_VALUE='private-key';window.IHG_Page={Data:{brand:'6c',language:'en',country:'us',locale:'us/en'}}");
    ihg.win.fetch = async () => new Response(JSON.stringify({redirectURL: 'https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Miami&private=token'}), {headers: {'content-type': 'application/json'}});
    const input = {path:'hotelsearchresults',destination:'Miami',localeCode:'en',regionCode:'us',brandCode:'6c',checkInDate:'23',checkInMonthYear:'102026',checkOutDate:'25',checkOutMonthYear:'102026',numberOfAdults:'2',numberOfChildren:'0',numberOfRooms:'1',rateCode:'6CBARC',qRtP:'6CBARC',corporateNumber:'',_pmid:'',radius:'30',brands:'',sortOrder:''};
    const capture = await ihg.execute('fetch.read', {document: idoc, endpoint: 'ihg.redirect', input, salt});
    assert.equal(capture.complete, true); assert.equal(capture.public.length, 0);
    const url = await ihg.execute('url.observe', {document: idoc, source: 'ihg.redirect', result: capture.result});
    assert.deepEqual(url.public, [{key:'qDest',value:'Miami'}]);
    ihg.replaceDocument();
    await assert.rejects(ihg.execute('url.observe', {document: idoc, source: 'ihg.redirect', result: capture.result}), (e: any) => e.code === 'document-changed');
});

test('4a async captures accept reviewed same-Document presentation and bound final private href before serialization', async t => {
    const f = primitiveFixture({provider: 'ihg', href:'https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Miami', html:''}); t.after(f.close); const document = await f.pin();
    f.win.eval(`window.gigya={accounts:{getAccountInfo({callback}){ document.documentElement.replaceWith(document.documentElement.cloneNode(true));history.replaceState(null,'',location.href+'&setPMCookies=true');callback({UID:'private-uid',isRegistered:true,errorCode:0});}}}`);
    const capture = await f.execute('sdk.read', {document, operation:'ihg.account', salt});
    assert.equal(capture.complete, true); assert.equal(capture.identities[0].shape, 'valid');
    f.win.eval(`window.gigya.accounts.getAccountInfo=({callback})=>{history.replaceState(null,'',location.href+'&bad='+ 'a'.repeat(8192));callback({UID:'private-uid',isRegistered:true,errorCode:0});}`);
    await assert.rejects(f.execute('sdk.read', {document, operation:'ihg.account', salt}), (e: any) => e.code === 'oversized');
});

test('Ruling 1 text canonicalisation is confined to registered IHG public leaves and cannot erase incomplete cancellation evidence', async t => {
    const {projectCapture} = await import('../src/hotel/connector/primitives/projection.js');
    const {endpoints} = await import('../src/hotel/connector/security-registry.js');
    const rule = endpoints['ihg.offers'];
    for (const [raw, expected] of [['Ｆｒｅｅ\r\n cancellation\t before noon', 'Free cancellation before noon'], ['password=private-canary', null], ['bearer PRIVATE', null], ['x'.repeat(8193), null], ['ﬃ'.repeat(3000), null]] as const) {
        const result = await projectCapture({value: {hotels:[{rateDetails:{offers:[{policies:{cancellationNoShow:{description:raw}}}]}}]}, facts:[], complete:true, limit:null, capturedAt:Date.now(), bytes:raw.length}, {source:'ihg.offers',projection:rule.projection,identities:rule.identities,facts:rule.facts}, salt, {kind:'private-result',id:actionId()});
        const text = result.observation.public.find(v => v.path.at(-1) === 'description');
        assert.equal(text?.value ?? null, expected);
        assert.equal(result.observation.complete, expected !== null);
    }
});


test('4a public reply validation and DOM text cannot launder private URL material', async t => {
    const {replyMatchesCommand} = await import('../src/hotel/connector/contract.js');
    const f = primitiveFixture({href: searchURL + '&opaque=sensitiveurlcanary'}); t.after(f.close); const document = await f.pin();
    const command = f.command('url.observe', {document, source:'current-document'});
    const result = await f.primitive.execute(command, f.context) as any;
    const reply = (publicCells: unknown[]) => ({protocol:1,owner:f.context.owner,requestId:command.requestId,method:'url.observe',ok:true,result:{...result,public:publicCells}});
    for (const cell of [{key:'destinationAddress.destination',value:'token=privatecanary'}, {key:'view',value:'grid'}, {key:'unregistered',value:'x'}]) assert.equal(replyMatchesCommand(reply([cell]), command), false);
    const extract = f.command('document.extract',{document,authority:'marriott.catalog',selectors:['.property-card'],fields:['attributes']});
    assert.equal(replyMatchesCommand({protocol:1,owner:f.context.owner,requestId:extract.requestId,method:extract.method,ok:true,result:{document,rows:[{attributes:[{name:'aria-label',value:f.win.location.href}]}],visitedNodes:1,complete:true,limit:null}},extract),false);
    const sdk = f.command('sdk.read',{document,operation:'hilton.configuration',salt});
    assert.equal(replyMatchesCommand({protocol:1,owner:f.context.owner,requestId:sdk.requestId,method:sdk.method,ok:true,result:{result:{kind:'private-result',id:actionId()},capturedAt:Date.now(),salt,structure:[],public:[{path:['APP_VER'],value:f.win.location.href}],identities:[],facts:[],complete:true,limit:null}},sdk),false);
    f.win.document.querySelector('.price')!.textContent = f.win.location.href;
    const snapshot = await f.execute('document.snapshot', {document,authority:'marriott.catalog',selectors:['.property-card']});
    assert.doesNotMatch(JSON.stringify(snapshot), /sensitiveurlcanary|opaque|https?:/);
    f.win.history.replaceState(null,'',searchURL + '&opaque=changed');
    assert.equal((await f.execute('url.compare',{document,url:result.url,recipe:'marriott.results-presentation'})).relation,'equivalent');
    // A same-route in-place rewrite rebases the binding; the snapshot still carries no URL material.
    assert.doesNotMatch(JSON.stringify(await f.execute('document.snapshot',{document,authority:'marriott.catalog',selectors:['.property-card']})), /sensitiveurlcanary|opaque|https?:/);
});
