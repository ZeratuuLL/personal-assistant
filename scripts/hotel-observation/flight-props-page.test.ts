import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import {JSDOM} from 'jsdom';
import {validFlightPropsPage,type FlightPropsPageResult} from './flight-props-protocol.js';
const href='https://www.hyatt.com/search/hotels/Miami?checkinDate=2099-11-23';
const built=buildSync({entryPoints:[fileURLToPath(new URL('./flight-props-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',globalName:'probe',logLevel:'silent'});
const c=vm.createContext({});vm.runInContext(built.outputFiles[0]!.text,c);const serialized=vm.runInContext('probe.flightPropsPage.toString()',c) as string;assert.doesNotMatch(serialized,/__name|probe\./);
const row=(id:string,value:unknown)=>id+':'+JSON.stringify(value)+'\n';
const frame=(id:string,tag:string,text:string)=>id+':'+tag+Buffer.byteLength(text).toString(16)+','+text;
const push=(stream:string)=>'self.__next_f.push('+JSON.stringify([1,stream])+');';
const model=()=>({hotelData:{hotelSummaries:[{hotelDetail:{spiritCode:'MIAXX',name:'Synthetic Miami Hotel',country:'US',region:'FL',accountId:'SECRET'},bookabilityStatus:'BOOKABLE',leadingRate:{rate:'129.50',currencyCode:'USD',points:15000,status:'BOOKABLE',rateAfterTax:149,rateIncludingFeesBeforeTaxes:'140.25',ratePlanCode:'STANDARD',rateFee:{value:'140.25',transKey:'PHASE 2'},taxes:[{taxCode:'CITY',taxAmount:'9.5',private:'SECRET'}],secret:'SECRET'}}],responseInfo:'hotelBeyondInitialRadius',account:'SECRET'},searchParams:{checkinDate:'2099-11-23',checkoutDate:'2099-11-26',rooms:'1',adults:'2',kids:'0',currency:'USD',usePoints:'false',token:'SECRET'},quickbookModel:{searchQuery:'Miami',fromDateString:'2099-11-23',toDateString:'2099-11-26',adultsPerRoom:2,rooms:1,children:0,isUsingPoints:false,isAccessible:false,spiritCode:'MIAXX'},destination:'Miami',locale:'en-US',lengthOfStay:3,isDatedSearch:true,aiDefaults:{currencyCode:'USD',defaultCostRateType:'PER_NIGHT',isSearchingWithPoints:false,member:'SECRET'},envvars:{cookie:'SECRET'},profile:{id:'SECRET'}});
function fixture(sources:string[]){
 const dom=new JSDOM('<body>PRIVATE BODY</body>',{url:href,runScripts:'outside-only'}),w=dom.window,d=w.document;
 for(const source of sources){const script=d.createElement('script');script.textContent=source;d.head.append(script);}
 Object.assign(w,{TextEncoder,TextDecoder});let ready='complete';Object.defineProperty(d,'readyState',{get:()=>ready});
 for(const key of ['localStorage','sessionStorage','fetch','XMLHttpRequest'])Object.defineProperty(w,key,{get(){throw Error('No private state/network');}});
 for(const key of ['body','cookie','forms'])Object.defineProperty(d,key,{get(){throw Error('No private DOM');},configurable:true});
 const fn=vm.runInContext('('+serialized+')',dom.getInternalVMContext());
 return {w,d,navigate:()=>dom.reconfigure({url:href+'&changed=1'}),loading:()=>{ready='loading';},run:(expected=href):FlightPropsPageResult=>{const result=JSON.parse(JSON.stringify(fn(expected)));assert.ok(validFlightPropsPage(result),JSON.stringify(result).slice(0,1000));return result;},close:()=>{for(const key of ['body','cookie','forms'])Reflect.deleteProperty(d,key);w.close();}};
}
function capture(stream:string){const f=fixture([push(stream)]);try{return f.run();}finally{f.close();}}

test('serialized projection accepts both anchored envelopes, metadata and split fragments without exposing private or unknown fields',()=>{
 const stream=row('0',['$','$L1',null,model()]),split=19,f=fixture(['const unrelated="PRIVATE";',' (self.__next_f=self.__next_f||[]).push([0]); ','self.__next_f.push([2,null]);',push(stream.slice(0,split)),push(stream.slice(split))]);
 try{const result=f.run();assert.equal(result.status,'captured');assert.equal(result.props!.hotelData.hotelSummaries[0]!.leadingRate!.rate,'129.50');assert.equal(result.props!.quickbookModel.adultsPerRoom,2);assert.equal(result.props!.searchParams.adults,'2');assert.equal(result.props!.hotelData.responseInfo,'hotelBeyondInitialRadius');assert.equal(result.counters.flightScripts,4);assert.equal(result.counters.metadataScripts,2);assert.equal(result.counters.channel1Scripts,2);assert.equal(result.counters.skippedScripts,1);assert.doesNotMatch(JSON.stringify(result),/SECRET|PRIVATE|accountId|envvars|token|cookie/);}finally{f.close();}
});
test('recognized malformed envelopes/channels invalidate complete earlier props and never execute source',()=>{
 for(const source of ['self.__next_f.push([1, bad]);','self.__next_f.push([1,"x"]);globalThis.PWN=1;','self.__next_f .push([1,"x"]);','self.__next_f.push([3,"x"]);','self.__next_f.push([1,4]);','self.__next_f.push([0,1]);','(self.__next_f=[]).push([1,"x"]);']){const f=fixture([push(row('0',model())),source]);try{const result=f.run();assert.equal(result.status,'parse-incomplete');assert.equal(result.props,null);assert.equal((f.w as any).PWN,undefined);}finally{f.close();}}
});
test('byte-framed T and binary rows allow embedded newlines/multibyte text and immediately adjacent row IDs',()=>{
 const m=model();m.hotelData.hotelSummaries[0]!.hotelDetail.name='$a';m.hotelData.hotelSummaries[0]!.leadingRate.rate='$b';
 const text='海景\nHotel 😀';let stream=frame('a','T',text)+row('b','129.50');let id=20;for(const tag of 'AOoUSsLlGgMmV')stream+=frame((id++).toString(16),tag,'é\n[]');stream+=':HL["/style.css","style"]\n:HL["/other.css","style"]\n2:I["module"]\n'+row('0',m);
 const f=fixture([push(stream.slice(0,11)),push(stream.slice(11))]);try{const result=f.run();assert.equal(result.status,'captured');assert.equal(result.props!.hotelData.hotelSummaries[0]!.hotelDetail!.name,text);assert.equal(result.props!.hotelData.hotelSummaries[0]!.leadingRate!.rate,'129.50');assert.equal(result.counters.rows,19);}finally{f.close();}
});
test('JSON/T references resolve fields, shared candidate identity is deduplicated, and unsupported/cyclic references stay unresolved',()=>{
 const m=model();m.hotelData.hotelSummaries[0]!.hotelDetail.name='$a';m.destination='$$literal';m.locale='$L8';const stream=row('0',['$1','$1'])+row('1',m)+row('a','$b')+frame('b','T','Referenced Hotel')+row('c','$d')+row('d','$c');
 const result=capture(stream);assert.equal(result.status,'captured');assert.equal(result.counters.candidates,1);assert.equal(result.props!.hotelData.hotelSummaries[0]!.hotelDetail!.name,'Referenced Hotel');assert.equal(result.props!.destination,'$$literal');assert.equal(result.props!.locale,null);assert.ok(result.counters.unresolvedReferences>0);
 const linked={...m,hotelData:'$2',searchParams:'$3',quickbookModel:'$4'};const separate=capture(row('0',['$L1'])+row('1',linked)+row('2',m.hotelData)+row('3',m.searchParams)+row('4',m.quickbookModel));assert.equal(separate.status,'captured');assert.equal(separate.props!.searchParams.rooms,'1');
});
test('duplicate IDs, incomplete rows, invalid framing and empty model IDs return no partial props',()=>{
 for(const tail of [row('0',{}),'1:{"broken":\n','1:{}','1:T5,hi','1:T2,é\n','1:Tg,x','1:A3,ab',':{}\n',':T1,a','FFFFFFFF:{}\n','123456789:{}\n']){const result=capture(row('0',model())+tail);assert.equal(result.status,'parse-incomplete',tail);assert.equal(result.props,null);}
 const normalizedDuplicate=capture(row('0',model())+row('00',{}));assert.equal(normalizedDuplicate.status,'parse-incomplete');
});
test('missing data is distinct from ambiguity and private branches are not traversed',()=>{
 assert.equal(capture(row('0',{account:model(),userProfile:model(),member:model(),envvars:model(),telemetry:model()})).status,'not-found');assert.equal(capture(row('0',{})).status,'not-found');assert.equal(capture('').status,'not-found');
 const result=capture(row('0',model())+row('1',model()));assert.equal(result.status,'ambiguous');assert.equal(result.counters.candidates,2);assert.equal(result.props,null);
});
test('summary/tax projection caps preserve explicit truncation and missing fields remain null',()=>{
 const m=model();const summary=m.hotelData.hotelSummaries[0]!;summary.leadingRate.taxes=Array.from({length:21},()=>({taxCode:'CITY',taxAmount:'1',private:'SECRET'}));m.hotelData.hotelSummaries=Array.from({length:51},()=>summary);m.hotelData.responseInfo='unknown-private-classification';
 const result=capture(row('0',m));assert.equal(result.status,'captured');assert.equal(result.props!.hotelData.hotelSummaries.length,50);assert.equal(result.props!.hotelData.hotelSummaries[0]!.leadingRate!.taxes!.length,20);assert.equal(result.counters.totalSummaries,51);assert.equal(result.counters.cappedSummaries,1);assert.equal(result.counters.cappedTaxes,50);assert.equal(result.props!.hotelData.responseInfo,null);assert.equal(result.props!.hotelData.responseInfoUnknown,true);assert.doesNotMatch(JSON.stringify(result),/unknown-private-classification/);
 const missing=capture(row('0',{hotelData:{hotelSummaries:[{}]},searchParams:null,quickbookModel:null}));assert.equal(missing.status,'captured');assert.equal(missing.props!.hotelData.hotelSummaries[0]!.leadingRate,null);assert.equal(missing.props!.destination,null);assert.equal(missing.props!.searchParams.rooms,null);assert.equal(missing.props!.hotelData.responseInfoUnknown,false);
});
test('script, UTF8 byte, total input and row budgets stop with finite diagnostics',()=>{
 const cases:[string[],string][]=[[Array(257).fill(''),'script-budget'],[['self.__next_f.push('+ ' '.repeat(2*1024*1024+1)],'script-bytes'],[['self.__next_f.push('+ 'é'.repeat(1100000)],'script-bytes'],[Array(3).fill('self.__next_f.push('+JSON.stringify([2,' '.repeat(1500000)])+');'),'total-bytes'],[[push(Array.from({length:4097},(_,i)=>row(i.toString(16),null)).join(''))],'row-budget']];
 for(const [sources,status] of cases){const f=fixture(sources);try{const result=f.run();assert.equal(result.status,status);assert.equal(result.props,null);}finally{f.close();}}
});
test('node, depth, reference and projected string budgets are distinct',()=>{
 assert.equal(capture(row('0',Array(100001).fill(null))).status,'node-budget');let deep:unknown={};for(let i=0;i<42;i++)deep={child:deep};assert.equal(capture(row('0',deep)).status,'depth-budget');
 let chain=row('0','$1');for(let i=1;i<=17;i++)chain+=row(i.toString(16),i===17?'end':'$'+(i+1).toString(16));assert.equal(capture(chain).status,'reference-budget');
 const m=model();m.hotelData.hotelSummaries[0]!.hotelDetail.name='x'.repeat(161);assert.equal(capture(row('0',m)).status,'string-budget');
});
test('projection byte cap removes oversized projected evidence with output-budget status',()=>{
 const m=model(),summary=m.hotelData.hotelSummaries[0]!;summary.leadingRate.taxes=Array.from({length:20},()=>({taxCode:'é'.repeat(80),taxAmount:'1'.repeat(80),private:'SECRET'}));m.hotelData.hotelSummaries=Array.from({length:50},()=>summary);
 const result=capture(row('0',m));assert.equal(result.status,'output-budget');assert.equal(result.props,null);assert.equal(result.counters.totalSummaries,50);
});
test('source scripts are skipped without body reads and original href/readiness are rechecked after capture',()=>{
 const unrelated=fixture(['const unrelated='+JSON.stringify('x'.repeat(5*1024*1024))+';',push(row('0',model()))]);try{const result=unrelated.run();assert.equal(result.status,'captured');assert.equal(result.counters.skippedScripts,1);assert.ok(result.counters.inputBytes<10000);}finally{unrelated.close();}
 const f=fixture([push(row('0',model()))]);try{const external=f.d.createElement('script');external.src='https://www.hyatt.com/public.js';Object.defineProperty(external,'textContent',{get(){throw Error('No external source body');}});f.d.head.append(external);assert.equal(f.run().status,'captured');f.loading();assert.equal(f.run().state,'context-changed');}finally{f.close();}
 const changed=fixture([push(row('0',model()))]);try{const script=changed.d.scripts[0]!,source=script.textContent;Object.defineProperty(script,'textContent',{get(){changed.navigate();return source;}});const result=changed.run();assert.equal(result.state,'context-changed');assert.equal(result.props,null);assert.ok(Object.values(result.counters).every(value=>value===0));}finally{changed.close();}
});
test('closed validator rejects extra/private keys, malformed projections, invalid counters and contradictory evidence',()=>{
 const valid=capture(row('0',model()));assert.equal(validFlightPropsPage(valid),true);const bad=(change:(value:FlightPropsPageResult)=>void)=>{const value=structuredClone(valid);change(value);assert.equal(validFlightPropsPage(value),false);};
 bad(value=>{(value as any).raw='PRIVATE';});bad(value=>{(value.props as any).profile='PRIVATE';});bad(value=>{(value.props!.hotelData.hotelSummaries[0]!.leadingRate as any).token='PRIVATE';});bad(value=>{value.status='other' as any;});bad(value=>{value.status='not-found';});bad(value=>{value.state='context-changed';});bad(value=>{value.props=null;});bad(value=>{value.counters.candidates=0;});bad(value=>{value.counters.totalSummaries=2;});bad(value=>{value.props!.hotelData.responseInfo='other' as any;});bad(value=>{value.props!.hotelData.responseInfoUnknown=true;});bad(value=>{value.props!.hotelData.hotelSummaries[0]!.leadingRate!.rate='USD 129';});bad(value=>{value.props!.hotelData.hotelSummaries[0]!.hotelDetail!.name='x'.repeat(161);});
 for(const invalid of [-1,NaN,Infinity,0.5,4194305])bad(value=>{value.counters.inputBytes=invalid;});bad(value=>{value.props!.lengthOfStay=Infinity;});bad(value=>{value.props!.hotelData.hotelSummaries=Array(51).fill(value.props!.hotelData.hotelSummaries[0]);});
});
