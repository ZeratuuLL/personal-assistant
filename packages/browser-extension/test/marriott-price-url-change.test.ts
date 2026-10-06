import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyMarriottPriceUrlChange,marriottPublicPriceUrlsEquivalent,validMarriottPriceUrlChange,marriottPriceManagedQueryKeys} from '../src/hotel/providers/marriott/url-validation.js';
import {marriottManagedValues} from '../src/hotel/providers/marriott/query.js';
const url='https://www.marriott.com/search/findHotels.mi',summary=(kind:string,changedManagedKeys:string[]=[],addedKeyCount:number|null=0,removedKeyCount:number|null=0)=>({kind,changedManagedKeys,addedKeyCount,removedKeyCount});
test('r8 URL classifier uses the fixed managed vocabulary and compares full per-key lists including multiplicity',()=>{
 const actual=Object.keys(marriottManagedValues({destination:'Miami',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2}));assert.deepEqual([...marriottPriceManagedQueryKeys],[...actual,'destinationAddress.destination'].sort());
 assert.deepEqual(classifyMarriottPriceUrlChange(url+'?numAdultsPerRoom=2',url+'?numAdultsPerRoom=1'),summary('managed-query-changed',['numAdultsPerRoom']));
 assert.deepEqual(classifyMarriottPriceUrlChange(url+'?roomCount=1',url+'?roomCount=1&roomCount=1'),summary('managed-query-changed',['roomCount']));
 assert.deepEqual(classifyMarriottPriceUrlChange(url+'?roomCount=1&roomCount=2',url+'?roomCount=2&roomCount=1'),summary('managed-query-changed',['roomCount']));
 assert.deepEqual(classifyMarriottPriceUrlChange(url+'?roomCount=1&fromDate=old&toDate=end',url+'?roomCount=2&fromDate=new'),summary('managed-query-changed',['fromDate','roomCount','toDate'],0,1));
 assert.deepEqual(classifyMarriottPriceUrlChange(url,url+'?destinationAddress.destination=Miami'),summary('managed-query-changed',['destinationAddress.destination'],1,0));
});
test('r8 URL classifier emits no site-supplied names or values and counts distinct added/removed keys',()=>{
 const before=url+'?privateAccount=SECRET&privateAccount=OTHER&token=PRIVATE',after=url+'?profileName=EMAIL&profileName=SECOND';const result=classifyMarriottPriceUrlChange(before,after);assert.deepEqual(result,summary('other-query-changed',[],1,2));assert.doesNotMatch(JSON.stringify(result),/privateAccount|SECRET|OTHER|token|PRIVATE|profileName|EMAIL|SECOND/);assert.ok(validMarriottPriceUrlChange(result));
 assert.deepEqual(classifyMarriottPriceUrlChange(url+'?privateKey=a',url+'?privateKey=b'),summary('other-query-changed'));
});
test('r8 URL classifier fixes origin/path/managed/other/fragment/equivalent precedence and ignores key order or equivalent encoding',()=>{
 const query='?roomCount=1&other=x';
 assert.equal(classifyMarriottPriceUrlChange(url+query+'#a','https://other.example/different?roomCount=2&other=y#b').kind,'origin-changed');
 assert.equal(classifyMarriottPriceUrlChange(url+query+'#a','https://www.marriott.com/different?roomCount=2&other=y#b').kind,'path-changed');
 assert.equal(classifyMarriottPriceUrlChange(url+query+'#a',url+'?roomCount=2&other=y#b').kind,'managed-query-changed');
 assert.equal(classifyMarriottPriceUrlChange(url+query+'#a',url+'?roomCount=1&other=y#b').kind,'other-query-changed');
 assert.deepEqual(classifyMarriottPriceUrlChange(url+query+'#a',url+query+'#b'),summary('fragment-only'));
 assert.deepEqual(classifyMarriottPriceUrlChange(url+'?fromDate=11%2F23%2F2026&other=hello+there&roomCount=1',url+'?roomCount=1&other=hello%20there&fromDate=11%2f23%2f2026'),summary('equivalent'));
});
test('r8 URL classifier bounds input and parsed entries before classification and handles malformed/unavailable metadata',()=>{
 const unavailable=summary('unavailable',[],null,null);
 for(const invalid of [undefined,null,42,'','not a URL','about:blank','https://user:secret@www.marriott.com/','https://www.marriott.com/?x=%ZZ','https://www.marriott.com/?x=%FF',url+'?x='+'a'.repeat(8192),url+'?'+Array.from({length:129},(_,i)=>'k'+i+'=x').join('&')]){assert.deepEqual(classifyMarriottPriceUrlChange(url,invalid),unavailable);assert.deepEqual(classifyMarriottPriceUrlChange(invalid,url),unavailable);}
 const maximal=url+'?'+Array.from({length:128},(_,i)=>'k'+i+'=x').join('&');assert.deepEqual(classifyMarriottPriceUrlChange(maximal,maximal),summary('equivalent'));
 const exact=url+'?x='+'a'.repeat(8192-url.length-3);assert.equal(exact.length,8192);assert.deepEqual(classifyMarriottPriceUrlChange(exact,exact),summary('equivalent'));
});
test('r8 URL classifier closed schema rejects arbitrary names, bounds and classification contradictions',()=>{
 for(const value of [summary('equivalent'),summary('fragment-only'),summary('other-query-changed'),summary('managed-query-changed',['roomCount'],1,0),summary('origin-changed',['roomCount'],0,1),summary('path-changed'),summary('unavailable',[],null,null)])assert.ok(validMarriottPriceUrlChange(value));
 const base=summary('managed-query-changed',['roomCount']);for(const patch of [{kind:'raw'},{raw:'PRIVATE'},{changedManagedKeys:['privateAccount']},{changedManagedKeys:['roomCount','roomCount']},{changedManagedKeys:['roomCount','fromDate']},{changedManagedKeys:[]},{addedKeyCount:-1},{addedKeyCount:129},{addedKeyCount:1.5},{removedKeyCount:Infinity},{addedKeyCount:null},{kind:'equivalent'},{kind:'other-query-changed'},{kind:'unavailable'}])assert.equal(validMarriottPriceUrlChange({...base,...patch}),false);
 assert.equal(validMarriottPriceUrlChange(summary('equivalent',[],1,0)),false);assert.equal(validMarriottPriceUrlChange(summary('unavailable')),false);const {removedKeyCount,...missing}=base;assert.equal(validMarriottPriceUrlChange(missing),false);
});


test('direct-r10 price equivalence permits observed presentation pairs and the exact initial-result fragment',()=>{
 const base=url+'?roomCount=1&opaque=a&opaque=b';
 const variants=[base,base+'&deviceType=desktop-web',base+'&view=list',base+'&deviceType=desktop-web&view=list'].flatMap(value=>[value,value+'#/0/']);
 for(const before of variants)for(const after of variants)assert.equal(marriottPublicPriceUrlsEquivalent(before,after),true);
 for(const pair of ['deviceType=mobile','deviceType=Desktop-web','deviceType=','view=map','view=List','view=','deviceType=desktop-web&deviceType=desktop-web','deviceType=desktop-web&deviceType=mobile','view=list&view=list','view=list&view=map']){
  const invalid=base+'&'+pair;
  for(const [before,after] of [[base,invalid],[invalid,base],[invalid,invalid]])assert.equal(marriottPublicPriceUrlsEquivalent(before,after),false,pair);
 }
});
test('direct-r10 accepted fragments preserve every other parsed key and within-key value order and multiplicity',()=>{
 const base=url+'?roomCount=1&opaque=a&opaque=b&empty=&encoded=hello+there';
 assert.equal(marriottPublicPriceUrlsEquivalent(base,url+'?encoded=hello%20there&opaque=a&roomCount=1&empty=&opaque=b&view=list'),true);
 for(const after of [base+'&unknown=x',base.replace('&empty=',''),base.replace('roomCount=1','roomCount=2'),base.replace('roomCount=1','roomCount=1&roomCount=1'),base.replace('opaque=a&opaque=b','opaque=b&opaque=a'),base.replace('opaque=a&opaque=b','opaque=a'),base.replace('opaque=a&opaque=b','opaque=a&opaque=a'),base.replace('opaque=a','opaque=c'),base.replace('empty=','empty=x')]){
  for(const fragment of ['', '#/0/']){
   assert.equal(marriottPublicPriceUrlsEquivalent(base+fragment,after+'&deviceType=desktop-web&view=list'+fragment),false);
   assert.equal(marriottPublicPriceUrlsEquivalent(after+fragment,base+fragment),false);
  }
 }
});
test('direct-r10 price equivalence rejects invalid URLs even when unchanged and keeps bounded strict origin/path/hash checks',()=>{
 for(const invalid of [undefined,null,42,'','not a URL',url.replace('https:','http:'),url.replace('www.marriott.com','marriott.com'),url.replace('www.marriott.com','foreign.example'),url.replace('/search/findHotels.mi','/search/findhotels.mi'),url.replace('/search/findHotels.mi','/'),url.replace('www.marriott.com','www.marriott.com:444'),url.replace('www.marriott.com','user:password@www.marriott.com'),...['#','#fragment','#/1/','#/0','#%2F0%2F','#/%30/','#/0%2F','#/0/#','#/0/?view=list','#/0/%20'].map(fragment=>url+fragment),url+'?x=%ZZ',url+'?x=%FF',url+'?x=\n',url+'?x='+'a'.repeat(8192),url+'?'+Array.from({length:129},(_,i)=>'k'+i+'=x').join('&')]){
  for(const [before,after] of [[url,invalid],[invalid,url],[invalid,invalid]])assert.equal(marriottPublicPriceUrlsEquivalent(before,after),false);
 }
 const maximal=url+'?'+Array.from({length:128},(_,i)=>'k'+i+'=x').join('&');assert.equal(marriottPublicPriceUrlsEquivalent(maximal,maximal),true);
});
