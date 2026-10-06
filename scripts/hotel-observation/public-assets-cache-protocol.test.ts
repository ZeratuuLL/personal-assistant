import test from 'node:test';
import assert from 'node:assert/strict';
import {publicAssetsCacheUrls,validPublicAssetsCacheFiles,validPublicAssetsCachePage,type HotelStaticCacheFile} from './public-assets-cache-protocol.js';
import {validPublicAssetUrl} from './public-assets-protocol.js';

const files=():HotelStaticCacheFile[]=>publicAssetsCacheUrls.map(url=>({url,status:'unavailable',mime:null,bytes:0,body:null}));
const cached=(url:string,text='const message="你好 🌎";'):HotelStaticCacheFile=>({url,status:'cached',mime:'application/javascript',bytes:Buffer.byteLength(text),body:Buffer.from(text).toString('base64')});
const rejects=(mutate:(rows:HotelStaticCacheFile[])=>void)=>{const rows=files();rows[0]=cached(publicAssetsCacheUrls[0]);mutate(rows);assert.equal(validPublicAssetsCacheFiles(rows),false);};

test('source list is a frozen fixed-order set of five public observed search chunks',()=>{
 assert.equal(publicAssetsCacheUrls.length,5);assert.equal(new Set(publicAssetsCacheUrls).size,5);assert.equal(Object.isFrozen(publicAssetsCacheUrls),true);assert.ok(publicAssetsCacheUrls.every(url=>validPublicAssetUrl(url)&&url.startsWith('https://www.hyatt.com/search/hotels/_next/static/chunks/')));
 assert.equal(publicAssetsCacheUrls[0],'https://www.hyatt.com/search/hotels/_next/static/chunks/app/%5Blang%5D/%5B...location%5D/page-3d56d989bb8db7ae.js');assert.equal(publicAssetsCacheUrls[4],'https://www.hyatt.com/search/hotels/_next/static/chunks/app/%5Blang%5D/%5B...location%5D/layout-4983394f2bed3c29.js');
});
test('ready requires a complete fixed-order result with independently valid cached UTF8 or zero-body per-file outcomes',()=>{
 const rows=files();rows[0]=cached(publicAssetsCacheUrls[0]);rows[1]!.status='rejected';rows[2]!.status='too-large';assert.equal(validPublicAssetsCacheFiles(rows),true);assert.equal(validPublicAssetsCachePage({state:'ready',files:rows}),true);assert.equal(validPublicAssetsCachePage({state:'ready',files:files()}),true);
 for(const mime of ['application/javascript','text/javascript','application/ecmascript','text/ecmascript']){rows[0]!.mime=mime;assert.equal(validPublicAssetsCacheFiles(rows),true);}
 rejects(rows=>{rows.pop();});rejects(rows=>{rows.push(rows[0]!);});rejects(rows=>{[rows[0],rows[1]]=[rows[1]!,rows[0]!];});rejects(rows=>{rows[1]!.url=rows[0]!.url;});assert.equal(validPublicAssetsCacheFiles(null),false);assert.equal(validPublicAssetsCacheFiles({length:5}),false);
});
test('altered URLs and extra fields cannot enter the cache artifact',()=>{
 for(const url of ['https://www.hyatt.com/other.js',publicAssetsCacheUrls[0]+'?private=1',publicAssetsCacheUrls[0]+'#x',publicAssetsCacheUrls[0].replace('www.hyatt.com','evil.invalid')])rejects(rows=>{rows[0]!.url=url;});
 for(const key of ['headers','cookies','token','response','text'])rejects(rows=>{(rows[0] as any)[key]='PRIVATE';});
 rejects(rows=>{delete (rows[0] as any).body;});rejects(rows=>{rows[0]=null as any;});
});
test('cached files require exact script MIME, positive bounded byte count and matching base64 body',()=>{
 for(const mime of [null,'text/html','application/json','Application/JavaScript','application/javascript; charset=utf-8',''])rejects(rows=>{rows[0]!.mime=mime;});
 for(const bytes of [0,-1,0.5,NaN,Infinity,1024*1024+1,Number.MAX_SAFE_INTEGER])rejects(rows=>{rows[0]!.bytes=bytes;});
 for(const body of [null,{},42])rejects(rows=>{rows[0]!.body=body as any;});rejects(rows=>{rows[0]!.bytes++;});rejects(rows=>{rows[0]!.body='A'.repeat(2*1024*1024);rows[0]!.bytes=1;});
});
test('base64 must be canonical, padded correctly and decode to valid UTF8',()=>{
 const invalidBase64=['Zh==','Zg','Zg===',' Zg==','Zg==\n','Zg =','_w==','####','Z==='];
 for(const body of invalidBase64)rejects(rows=>{Object.assign(rows[0]!,{body,bytes:1});});
 for(const bytes of [[0xff],[0xc0,0xaf],[0xe2],[0xed,0xa0,0x80],[0xf4,0x90,0x80,0x80]])rejects(rows=>{Object.assign(rows[0]!,{body:Buffer.from(bytes).toString('base64'),bytes:bytes.length});});
 const rows=files();for(const text of ['f','fo','foo','\u0000','é','😀']){rows[0]=cached(publicAssetsCacheUrls[0],text);assert.equal(validPublicAssetsCacheFiles(rows),true);}
});
test('one MiB per file and four MiB aggregate are accepted exactly and excess is refused',()=>{
 const text='a'.repeat(1024*1024),rows=files();for(let index=0;index<4;index++)rows[index]=cached(publicAssetsCacheUrls[index]!,text);assert.equal(validPublicAssetsCacheFiles(rows),true);
 rows[4]=cached(publicAssetsCacheUrls[4],'x');assert.equal(validPublicAssetsCacheFiles(rows),false);rows[4]=files()[4]!;rows[0]=cached(publicAssetsCacheUrls[0],text+'x');assert.equal(validPublicAssetsCacheFiles(rows),false);
});
test('nonbody outcomes cannot carry cached bytes, body, MIME or unrecognized status',()=>{
 for(const status of ['unavailable','rejected','too-large'] as const){const rows=files();rows[0]!.status=status;assert.equal(validPublicAssetsCacheFiles(rows),true);for(const change of [{body:''},{body:'Zg=='},{bytes:1},{mime:'application/javascript'}]){const altered=structuredClone(rows);Object.assign(altered[0]!,change);assert.equal(validPublicAssetsCacheFiles(altered),false);}}
 for(const status of ['ready','timeout','error',0,null,{}])rejects(rows=>{rows[0]!.status=status as any;});
});
test('closed page envelope requires all five ready files or completely empty terminal errors',()=>{
 for(const state of ['site-changed','timeout']){assert.equal(validPublicAssetsCachePage({state,files:[]}),true);assert.equal(validPublicAssetsCachePage({state,files:files()}),false);assert.equal(validPublicAssetsCachePage({state,files:[],headers:'PRIVATE'}),false);}
 for(const value of [{state:'ready',files:[]},{state:'ready',files:files(),body:'PRIVATE'},{state:'other',files:[]},{state:'ready'},{files:[]},null,[]])assert.equal(validPublicAssetsCachePage(value),false);
});
