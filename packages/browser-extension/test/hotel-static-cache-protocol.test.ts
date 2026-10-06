import test from 'node:test';
import assert from 'node:assert/strict';
import {hotelFailures} from '../src/hotel/protocol.js';
import {marriottStaticCacheAction,marriottStaticCacheUrls,staticCacheAction,staticCacheKind,staticCacheLimit,staticCacheUrls,validStaticCacheRequest,validStaticCacheFiles,validStaticCacheResult,staticCacheMatchesRequest,emptyStaticCache,type HotelStaticCacheRequest,type HotelStaticCacheFile} from '../src/hotel/static-cache-protocol.js';

const request:HotelStaticCacheRequest={source:'hyatt',profile:'synthetic',action:staticCacheAction};
const files=():HotelStaticCacheFile[]=>staticCacheUrls.map(url=>({url,status:'cached',mime:'text/javascript',bytes:3,body:'Ly8K'}));
const result=()=>({...emptyStaticCache(request,'ready'),files:files()});

test('request has only an explicit Hyatt profile and fixed developer action',()=>{
 assert.equal(staticCacheAction,'dev-read-hyatt-static-cache-v3');assert.equal(staticCacheKind,'hotel-static-cache-v1');assert.equal(staticCacheLimit,6*1024*1024);
 assert.ok(validStaticCacheRequest(request));
 for(const key of ['step','url','urls','script','selector','tabId','headers','expected','body'])assert.equal(validStaticCacheRequest({...request,[key]:'untrusted'}),false);
 for(const source of ['marriott','hilton','ihg','HYATT',null,['hyatt']])assert.equal(validStaticCacheRequest({...request,source}),false);
 for(const profile of ['', 'A', '../synthetic','x'.repeat(33),null,0,['synthetic']])assert.equal(validStaticCacheRequest({...request,profile}),false);
 for(const action of ['dev-discover-hotel-entry-v2','dev-read-hyatt-static-cache-v1',null,['dev-read-hyatt-static-cache-v1']])assert.equal(validStaticCacheRequest({...request,action}),false);
 assert.ok(validStaticCacheRequest({...request,profile:'a_2-'.repeat(8)}));
});
test('ready requires exactly all four fixed URLs in order and no extra file fields',()=>{
 assert.ok(validStaticCacheFiles(files()));assert.ok(validStaticCacheResult(result()));assert.ok(staticCacheMatchesRequest(result(),request));
 for(const malformed of [[],files().slice(0,3),[...files(),files()[0]],files().reverse(),[...files().slice(0,3),files()[0]],null])assert.equal(validStaticCacheFiles(malformed),false);
 for(const change of [{url:'https://www.hyatt.com/hds/static/elements/0.35.0/bellhop/bellhop.esm.js'},{url:staticCacheUrls[0]+'?token=secret'},{url:'https://evil.example/public.js'},{extra:'unknown'}])assert.equal(validStaticCacheFiles([{...files()[0],...change},...files().slice(1)]),false);
});
test('per-file failures have no retained source, MIME, counts or error text',()=>{
 for(const status of ['unavailable','rejected','too-large'] as const){
  const failed=files().map(file=>({...file,status,mime:null,bytes:0,body:null}));assert.ok(validStaticCacheFiles(failed));assert.ok(validStaticCacheResult({...result(),files:failed}));
  for(const change of [{body:''},{body:'Ly8K'},{bytes:1},{bytes:-1},{bytes:'0'},{mime:'text/javascript'},{error:'private details'}])assert.equal(validStaticCacheFiles([{...failed[0],...change},...failed.slice(1)]),false);
 }
 for(const status of ['timeout','error','unknown',null,['unavailable']])assert.equal(validStaticCacheFiles([{...files()[0],status,mime:null,bytes:0,body:null},...files().slice(1)]),false);
});
test('cached bodies require canonical base64, exact positive bytes and fatal UTF-8 decoding',()=>{
 const check=(change:Record<string,unknown>)=>validStaticCacheFiles([{...files()[0],...change},...files().slice(1)]);
 for(const change of [{body:null},{body:''},{body:'Ly8K\n'},{body:'Ly8_'},{body:'Ly8K='},{body:'YQ==',bytes:2},{body:'YR==',bytes:1},{body:'YQ',bytes:1},{body:'/w==',bytes:1},{body:'4oI=',bytes:2},{bytes:0},{bytes:-1},{bytes:0.5},{bytes:Infinity},{bytes:'3'}])assert.equal(check(change),false);
 assert.ok(check({body:'YQ==',bytes:1}));assert.ok(check({body:Buffer.from('const x="✓";').toString('base64'),bytes:Buffer.byteLength('const x="✓";')}));
 for(const mime of ['application/javascript','text/javascript','application/ecmascript','text/ecmascript','application/x-javascript'])assert.ok(check({mime}));
 for(const mime of [null,'Text/JavaScript','text/javascript; charset=utf-8','application/json','text/html','text/javascriptx','application/x-javascriptx','application/xjavascript',['text/javascript']])assert.equal(check({mime}),false);
});
test('cached sizes are bounded before decoding and admit four one-MiB slots under the frame cap',()=>{
 const full=Buffer.alloc(1024*1024,32).toString('base64');
 const max=files().map(file=>({...file,body:full,bytes:1024*1024}));
 assert.ok(validStaticCacheFiles(max));assert.ok(validStaticCacheResult({...result(),files:max}));assert.ok(Buffer.byteLength(JSON.stringify({...result(),files:max}))<staticCacheLimit);
 assert.equal(validStaticCacheFiles([{...max[0],bytes:1024*1024+1},...max.slice(1)]),false);
 assert.equal(validStaticCacheFiles([{...max[0],body:full+'AAAA'},...max.slice(1)]),false);
});
test('finite failures must have empty files; ready cannot be produced by an empty helper',()=>{
 assert.equal(validStaticCacheResult(emptyStaticCache(request,'ready')),false);
 for(const outcome of [...hotelFailures,'challenge','rate-limited'] as const){const value=emptyStaticCache(request,outcome);assert.ok(validStaticCacheResult(value));assert.deepEqual(value.files,[]);assert.equal(validStaticCacheResult({...value,files:files()}),false);}
 for(const outcome of ['authenticated','unknown',null,['ready']])assert.equal(validStaticCacheResult({...result(),outcome}),false);
});
test('result context, timestamp, source, scope and exact shape cannot claim account verification',()=>{
 for(const change of [{kind:'hotel-entry-evidence-v2'},{source:'hilton'},{context:'authenticated'},{observedAt:0},{observedAt:-1},{observedAt:0.5},{observedAt:Infinity},{observedAt:'1'},{proof:'not-allowed'},{phase:'completed'},{profile:'INVALID'}])assert.equal(validStaticCacheResult({...result(),...change}),false);
 assert.equal(staticCacheMatchesRequest({...result(),profile:'other'},request),false);
 assert.equal(staticCacheMatchesRequest(result(),{...request,action:'invalid'} as unknown as HotelStaticCacheRequest),false);
 const {files:missing,...withoutFiles}=result();assert.equal(validStaticCacheResult(withoutFiles),false);
});

test('Marriott action and literal positional allowlist reject arbitrary URL input and cross-source responses',()=>{
 const request={source:'marriott',profile:'synthetic',action:marriottStaticCacheAction} as const;
 const slots=marriottStaticCacheUrls.map(url=>({url,status:'cached' as const,mime:'text/javascript',bytes:3,body:'Ly8K'}));
 assert.equal(slots.length,22);assert.equal(new Set(slots.map(file=>file.url)).size,22);assert.ok(validStaticCacheRequest(request));assert.ok(validStaticCacheFiles(slots,'marriott'));assert.ok(staticCacheMatchesRequest({...emptyStaticCache(request,'ready'),files:slots},request));
 for(const source of ['hyatt','hilton','ihg'])assert.equal(validStaticCacheRequest({...request,source}),false);
 for(const key of ['url','urls','script','selector','headers','tabId'])assert.equal(validStaticCacheRequest({...request,[key]:'caller'}),false);
 for(const malformed of [slots.slice(1),slots.slice().reverse(),[...slots.slice(0,-1),slots[0]],slots.map((file,i)=>i?file:{...file,url:file.url+'?x=1'})])assert.equal(validStaticCacheFiles(malformed,'marriott'),false);
 assert.equal(validStaticCacheFiles(slots),false);assert.equal(staticCacheMatchesRequest(result(),request),false);
 assert.equal(staticCacheMatchesRequest({...emptyStaticCache(request,'ready'),files:slots},{...request,profile:'other'}),false);
});
test('Marriott aggregate decoded and wire limits reject oversized cached and unavailable envelopes',()=>{
 const request={source:'marriott',profile:'synthetic',action:marriottStaticCacheAction} as const;
 const slots:HotelStaticCacheFile[]=marriottStaticCacheUrls.map(url=>({url,status:'unavailable',mime:null,bytes:0,body:null}));
 const full=Buffer.alloc(1024*1024,32).toString('base64');
 for(let i=0;i<4;i++)slots[i]={...slots[i]!,status:'cached',mime:'text/javascript',bytes:1024*1024,body:full};
 const value={...emptyStaticCache(request,'ready'),files:slots};assert.ok(validStaticCacheResult(value));assert.ok(Buffer.byteLength(JSON.stringify(value))<staticCacheLimit);
 slots[4]={...slots[4]!,status:'cached',mime:'text/javascript',bytes:1,body:'IA=='};assert.equal(validStaticCacheResult(value),false);
 slots[4]={...slots[4]!,status:'cached',mime:'text/javascript',bytes:1024*1024+1,body:full+'AAAA'};assert.equal(validStaticCacheResult(value),false);
 slots[4]={...slots[4]!,status:'cached',mime:'text/javascript',bytes:1,body:'x'.repeat(staticCacheLimit)};assert.equal(validStaticCacheResult(value),false);
});
