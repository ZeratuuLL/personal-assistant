import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import {JSDOM} from 'jsdom';
import {performHyattFormProbe,type HyattBootstrapDependencies,type HyattBootstrapTabs} from '../src/hotel/hyatt-bootstrap-flow.js';
import {hyattOverviewResourcesPage} from '../src/hotel/hyatt-overview-resources-page.js';
import {hyattBootstrapVersion,validHyattFormProbeRequest,validHyattAccountStructure,validHyattAccountOverview,validHyattOverviewResources,hyattSafeScriptPath,hyattNextScriptPath,hyattFormProbeResultMatches,hyattAccountOverviewUrl,hyattOverviewRouteReason,type HyattAccountStructure,type HyattAccountOverview,type HyattOverviewResources,type HyattOverviewNavigation,type HyattOverviewLabel,type HyattStructureSample,type HyattFormProbeRequest} from '../src/hotel/hyatt-bootstrap-protocol.js';
import {hyattAccountStructurePage} from '../src/hotel/hyatt-account-structure-page.js';
import {hyattNativeResultDocument} from '../src/hotel/hyatt-native-result-document.js';
// The developer `account-structure` probe keeps the legacy loyalty page; in this
// file `hyattAccountUrl` means that legacy route, not the v8 production route.
import {hyattLoyaltyUrl as hyattAccountUrl,hyattAccountUrl as productionAccountUrl} from '../src/hotel/hyatt-account-protocol.js';
import {hyattTraditionalLoginUrl} from '../src/hotel/hyatt-recovery-protocol.js';
import type {HotelBrowserApi} from '../src/hotel/tabs.js';

// Serialized reader under jsdom: no browser, provider or account state.
const built=buildSync({entryPoints:[fileURLToPath(new URL('../src/hotel/hyatt-account-structure-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',globalName:'structure',logLevel:'silent'}),context=vm.createContext({});
vm.runInContext(built.outputFiles[0]!.text,context);const serialized=vm.runInContext('structure.hyattAccountStructurePage.toString()',context) as string;assert.doesNotMatch(serialized,/__name|structure\./);
function page(html:string,url=hyattAccountUrl){
 const dom=new JSDOM('<body>'+html+'</body>',{url,runScripts:'outside-only'}),w=dom.window,effects={clicks:0,focus:0,input:0};
 Object.defineProperty(w.Element.prototype,'getClientRects',{value(this:Element){return this.hasAttribute('data-hidden')?[]:[{}];}});
 for(const key of ['localStorage','sessionStorage','fetch','XMLHttpRequest'])try{Object.defineProperty(w,key,{get(){throw Error('private state forbidden');}});}catch{}
 Object.defineProperty(w.document,'cookie',{get(){throw Error('cookie forbidden');},configurable:true});
 w.HTMLElement.prototype.focus=function(){effects.focus++;};
 for(const type of ['click','input','change'])w.document.addEventListener(type,()=>{if(type==='click')effects.clicks++;else effects.input++;},true);
 const fn=vm.runInContext('('+serialized+')',dom.getInternalVMContext());
 return {document:w.document,effects,run:(href=hyattAccountUrl)=>JSON.parse(JSON.stringify(fn(href,hyattAccountUrl,hyattTraditionalLoginUrl))) as HyattAccountStructure|null,
  overview:(href=hyattAccountOverviewUrl)=>JSON.parse(JSON.stringify(fn(href,hyattAccountUrl,hyattTraditionalLoginUrl,hyattAccountOverviewUrl))) as (HyattAccountStructure&{overview:HyattAccountOverview})|null,close:()=>w.close()};
}
const pairing=(count:'none'|'one'|'many'='none',valid=false)=>({count,valid});
const blankLabel=():HyattOverviewLabel=>({labels:'none',tags:[],shadow:false,labelControl:pairing(),dtDd:pairing(),ariaLabelledby:pairing(),adjacentSibling:pairing()});
const overviewOf=(patch:Partial<HyattAccountOverview>={}):HyattAccountOverview=>({memberId:blankLabel(),worldOfHyattNumber:blankLabel(),myAccountHeading:'none',myAccountControl:'none',signOut:'none',...patch});
const navigationOf=(patch:Partial<HyattOverviewNavigation>={}):HyattOverviewNavigation=>({state:'absent',status:'unavailable',type:'unavailable',transfer:'unavailable',encoded:'unavailable',decoded:'unavailable',worker:'unavailable',redirects:'unavailable',...patch});
const resourcesOf=(patch:Partial<HyattOverviewResources>={}):HyattOverviewResources=>({version:3,components:{tags:[],invalidNames:'none',truncated:false,limit:'complete'},scripts:{paths:[],hosts:[],redacted:'none',nextRedacted:'none',truncated:false},
 timeline:'empty',entries:'none',possiblyTruncated:false,requests:[],requestsTruncated:false,navigation:navigationOf(),...patch});
const sampleOf=(patch:Record<string,unknown>={})=>({readyState:'complete',elements:'10-99',undefinedCustom:'none',customWithoutOpenRoot:'none',iframes:'none',bodyText:'short',route:'account-page',notice:'none',visibleSignIn:'none',accountMenu:'none',signedInControl:'none',bannerSignIn:'none',...patch}) as HyattStructureSample;
const signature=(patch:Record<string,unknown>)=>({count:'one',phrase:'sign-in',tag:'anchor',visible:true,header:false,banner:false,nav:false,footer:false,main:false,shadow:false,target:'absent',yourAccountLabel:false,haspopup:'absent',expanded:'absent',disabled:false,...patch});

test('structure reader distinguishes header, footer, banner and shadow ancestry and never leaks values',()=>{
 const f=page('<header><a href="/en-US/member/sign-in/traditional?returnUrl=PRIVATE_RETURN">Sign In</a><x-host></x-host></header>'+
  '<footer><a href="https://other.example/PRIVATE_PATH">sign in</a></footer><div role="banner"><span role="button">Sign In</span></div>'+
  '<main><a data-hidden href="/loyalty/en-US?PRIVATE_QUERY">Sign In</a></main><nav><a>My Account</a></nav>');
 try{
  f.document.querySelector('x-host')!.attachShadow({mode:'open'}).innerHTML='<div role="navigation"><button aria-label="Your account" aria-haspopup="menu" aria-expanded="false">Sign In or Join</button></div>';
  const result=f.run()!;assert.ok(validHyattAccountStructure(result),JSON.stringify(result));
  assert.equal(result.limit,'complete');assert.equal(result.stable,false);assert.equal(result.visibleSignIn,'many');assert.equal(result.accountMenu,'one');assert.equal(result.signedInControl,'one');assert.equal(result.truncated,false);
  const expected=[
   signature({header:true,target:'traditional-login'}),
   signature({footer:true,target:'other-origin'}),
   signature({tag:'role-button',banner:true}),
   signature({visible:false,main:true,target:'account-page'}),
   signature({phrase:'sign-in-or-join',tag:'button',header:true,nav:true,shadow:true,yourAccountLabel:true,haspopup:'menu',expanded:'false'}),
  ];
  for(const value of expected)assert.ok(result.signatures.some(item=>JSON.stringify(item)===JSON.stringify(value)),JSON.stringify(value));
  assert.equal(result.signatures.length,expected.length);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|other\.example|hyatt\.com|Sign In|loyalty/);
  assert.deepEqual(f.effects,{clicks:0,focus:0,input:0});
 }finally{f.close();}
});

test('structure reader classifies only exact canonical paths and refuses unsafe link targets as invalid',()=>{
 const f=page('<a href="/en-US/member/sign-in/traditional/extra">Sign In</a><a href="javascript:PRIVATE()">Sign In</a><a href="https://user:PRIVATE@www.hyatt.com/">Sign In</a>'+
  '<a href="/en-US/home">Sign In</a><a href="http://[bad">Sign In</a><button disabled>Sign In</button><a aria-disabled="true">Sign In</a>');
 try{
  const result=f.run()!;assert.ok(validHyattAccountStructure(result));
  const targets=result.signatures.map(item=>`${item.tag}:${item.target}:${item.count}:${item.disabled}`).sort();
  assert.deepEqual(targets,['anchor:absent:one:true','anchor:invalid:many:false','anchor:same-origin-other:many:false','button:absent:one:true']);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|user/);
 }finally{f.close();}
});

test('structure reader bounds signatures, traversal and pin',()=>{
 let html='';for(const region of ['header','footer','main','nav'])html+=`<${region}><a href="/loyalty/en-US">Sign In</a><a>Sign In</a><button>Sign In</button></${region}>`;
 const many=page(html);try{const result=many.run()!;assert.ok(validHyattAccountStructure(result));assert.equal(result.signatures.length,8);assert.equal(result.truncated,true);}finally{many.close();}
 const deep=page('<a>Sign In</a>');
 try{for(let index=0;index<130;index++){const host=deep.document.createElement('x-host');deep.document.body.append(host);host.attachShadow({mode:'open'}).innerHTML='<span></span>';}
  const limited=deep.run()!;assert.ok(validHyattAccountStructure(limited));
  assert.deepEqual({...limited,samples:[]},{version:1,limit:'traversal-limit',stable:false,visibleSignIn:'none',accountMenu:'none',signedInControl:'none',signatures:[],truncated:false,samples:[]});assert.equal(limited.samples.length,1);}finally{deep.close();}
 const moved=page('<a>Sign In</a>');try{assert.equal(moved.run(hyattAccountUrl+'/other'),null);}finally{moved.close();}
});

test('account-structure protocol: v5, legacy request unchanged, strict target and result binding',()=>{
 assert.equal(hyattBootstrapVersion,19);
 // Regression: the legacy structure probe route is unchanged and distinct from production.
 assert.equal(hyattAccountUrl,'https://www.hyatt.com/loyalty/en-US');assert.equal(productionAccountUrl,hyattAccountOverviewUrl);
 const legacy={source:'hyatt',profile:'synthetic',action:'probe-form',automaticTimeoutMs:60000},scope={source:'hyatt' as const,profile:'synthetic'};
 assert.equal(validHyattFormProbeRequest(legacy),true);
 for(const target of ['login-form','account-structure'])assert.equal(validHyattFormProbeRequest({...legacy,target}),true);
 for(const value of [{...legacy,target:'menu'},{...legacy,target:undefined},{...legacy,target:'account-structure',url:'x'},{...legacy,credential:{}}])assert.equal(validHyattFormProbeRequest(value),false,JSON.stringify(value));
 const result:HyattAccountStructure={version:1,limit:'complete',stable:true,visibleSignIn:'one',accountMenu:'none',signedInControl:'none',signatures:[signature({footer:true}) as never],truncated:false,samples:[sampleOf()]};
 assert.equal(hyattFormProbeResultMatches({status:'account-structure',structure:result},{...scope,target:'account-structure'}),true);
 // Samples: one to six, exact keys and finite values only.
 assert.equal(validHyattAccountStructure({...result,samples:Array.from({length:6},()=>sampleOf())}),true);
 for(const samples of [[],Array.from({length:7},()=>sampleOf()),[{...sampleOf(),text:'PRIVATE'}],[sampleOf({elements:'12'})],[sampleOf({notice:'PRIVATE heading'})],[sampleOf({route:'https://www.hyatt.com/'})],[sampleOf({bodyText:'PRIVATE'})]])
  assert.equal(validHyattAccountStructure({...result,samples}),false,JSON.stringify(samples).slice(0,80));
 assert.equal(hyattFormProbeResultMatches({status:'account-structure',structure:result},scope),false,'never for the legacy target');
 assert.equal(hyattFormProbeResultMatches({status:'session-present'},{...scope,target:'account-structure'}),false);
 assert.equal(hyattFormProbeResultMatches({status:'site-changed',phase:'initial-account',stage:'document-changing'},{...scope,target:'account-structure'}),true);
 for(const bad of [{...result,extra:true},{...result,visibleSignIn:'two'},{...result,signatures:[{...signature({}),text:'PRIVATE'}]},{...result,signatures:[signature({target:'https://x'})]},
  {...result,signatures:[signature({}),signature({})]},{...result,signatures:Array.from({length:9},(_,index)=>signature({header:index%2===0,footer:index>3,main:index>6}))}])
  assert.equal(validHyattAccountStructure(bad),false,JSON.stringify(bad).slice(0,120));
});

// Flow: fake owned tab, fixed pins and scripted structure reads.
// `overview` selects the v9 target; `tab` overrides the committed tab state per
// `tabs.get` call (raw URLs stay inside the fake and must never be returned).
function flow(options:{reads?:HyattAccountStructure[];routeAfter?:number;documentAfter?:number;cleanup?:boolean;overview?:boolean;evidence?:unknown;resources?:unknown;tab?:(gets:number,pins:number)=>{url?:string;pendingUrl?:string;status?:string}}={}){
 let time=1000,pins=0,reads=0,closed=0,gets=0;const calls:string[]=[],url=options.overview?hyattAccountOverviewUrl:hyattAccountUrl;
 const base:HyattAccountStructure={version:1,limit:'complete',stable:false,visibleSignIn:'one',accountMenu:'none',signedInControl:'none',signatures:[signature({footer:true}) as never],truncated:false,samples:[sampleOf()]};
 const never=(name:string)=>async()=>{throw Error('forbidden '+name);};
 const tabs:HyattBootstrapTabs={initialize:async()=>{calls.push('initialize');},openAccount:never('production account route'),openLoyalty:async()=>{calls.push('open');return 17;},openAccountOverview:async()=>{calls.push('open-overview');return 17;},openTraditional:never('login route'),inspect:never('inspect'),navigateTraditional:never('navigate'),pinTraditional:never('pinTraditional'),observeResponse:never('observe'),show:never('show'),
  close:async()=>{closed++;return options.cleanup!==false;}};
 const api={
  tabs:{get:async(id:number)=>{assert.equal(id,17);gets++;if(options.tab)return {id:17,status:'complete',...options.tab(gets,pins)};return {id:17,url:options.routeAfter!==undefined&&pins>=options.routeAfter?'https://www.hyatt.com/en-US/member/sign-in/traditional':url,status:'complete'};}},
  scripting:{executeScript:async({target,world,func,args}:any)=>{
   assert.equal(target.tabId,17);assert.equal(world,'ISOLATED');
   if(func===hyattNativeResultDocument){pins++;assert.deepEqual(args,[url]);return [{documentId:options.documentAfter!==undefined&&pins>options.documentAfter?'replacement':'account',result:'ready'}];}
   if(func===hyattOverviewResourcesPage){
    assert.equal(options.overview,true,'only the overview target reads resources');assert.deepEqual(target.documentIds,['account']);assert.deepEqual(args,[hyattAccountOverviewUrl]);
    calls.push('resources');return [{documentId:'account',result:'resources' in options?options.resources:resourcesOf()}];
   }
   assert.equal(func,hyattAccountStructurePage);assert.deepEqual(target.documentIds,['account']);
   assert.deepEqual(args,options.overview?[hyattAccountOverviewUrl,hyattAccountUrl,hyattTraditionalLoginUrl,hyattAccountOverviewUrl]:[hyattAccountUrl,hyattAccountUrl,hyattTraditionalLoginUrl]);
   calls.push('structure');const value=options.reads?.[Math.min(reads,(options.reads?.length??1)-1)]??base;reads++;
   return [{documentId:'account',result:options.overview?{...value,overview:'evidence' in options?options.evidence:overviewOf()}:value}];
  }},
 } as unknown as HotelBrowserApi;
 const dependencies:HyattBootstrapDependencies={now:()=>time,pause:async ms=>{time+=ms;},tabs:()=>tabs};
 const request:HyattFormProbeRequest={source:'hyatt',profile:'synthetic',action:'probe-form',automaticTimeoutMs:60000,target:options.overview?'account-overview-structure':'account-structure'};
 return {run:()=>performHyattFormProbe(request,api,new AbortController().signal,dependencies),calls,counts:()=>({reads,closed}),base};
}
test('account-structure flow takes six pinned readiness samples and runs no account, menu or login step',async()=>{
 const f=flow(),answer=await f.run();
 assert.deepEqual(answer,{result:{status:'account-structure',structure:{...f.base,stable:true,samples:Array.from({length:6},()=>sampleOf())}},cleanupComplete:true});
 assert.deepEqual(f.calls,['initialize','open',...Array.from({length:6},()=>'structure')]);assert.deepEqual(f.counts(),{reads:6,closed:1});
 // The timeline keeps each read's own sample in order (here: controls appear late).
 const late={...f.base,samples:[sampleOf({readyState:'interactive',undefinedCustom:'1-9'})]},ready={...f.base,visibleSignIn:'one' as const,samples:[sampleOf({visibleSignIn:'one',bannerSignIn:'one'})]};
 const timeline=flow({reads:[late,late,ready]}),value=await timeline.run(),structure=(value.result as {structure:HyattAccountStructure}).structure;
 assert.deepEqual(structure.samples.map(sample=>sample.readyState),['interactive','interactive','complete','complete','complete','complete']);
 assert.equal(structure.samples[2]!.bannerSignIn,'one');assert.equal(structure.stable,true,'stable compares account-control structure only');
 // Structurally different reads are reported as not stable (never an auth state).
 const changing=flow({reads:[f.base,{...f.base,visibleSignIn:'many'}]}),changed=await changing.run();
 assert.equal(changed.result.status,'account-structure');assert.equal((changed.result as {structure:HyattAccountStructure}).structure.stable,false);
});

test('structure reader adds one finite readiness sample without page values',()=>{
 const f=page('<h1>Access Denied</h1><div role="banner"><nav><button>Sign In or Join</button></nav></div><iframe title="PRIVATE frame"></iframe><x-widget>PRIVATE text</x-widget><p>PRIVATE member 12345</p>');
 try{
  const result=f.run()!;assert.ok(validHyattAccountStructure(result));assert.equal(result.samples.length,1);const sample=result.samples[0]!;
  assert.equal(sample.notice,'access-denied');assert.equal(sample.route,'account-page');assert.equal(sample.iframes,'1-9');assert.equal(sample.bodyText,'short');
  assert.equal(sample.customWithoutOpenRoot,'1-9');assert.ok(['none','1-9'].includes(sample.undefinedCustom));assert.equal(sample.bannerSignIn,'one');assert.equal(sample.visibleSignIn,'one');
  assert.ok(['loading','interactive','complete'].includes(sample.readyState));assert.equal(sample.elements,'10-99');
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|12345|Access Denied|hyatt\.com|loyalty/);assert.deepEqual(f.effects,{clicks:0,focus:0,input:0});
 }finally{f.close();}
 for(const [html,notice] of [['<h2>Verify you are human</h2>','challenge'],['<h1>Something went wrong.</h1>','site-error'],['<h1>Welcome</h1>','none']] as const){
  const g=page(html);try{assert.equal(g.run()!.samples[0]!.notice,notice,html);}finally{g.close();}
 }
 const empty=page('');try{assert.equal(empty.run()!.samples[0]!.bodyText,'empty');}finally{empty.close();}
});
test('account-structure flow fails closed on route or document change and on cleanup failure',async()=>{
 // The tab leaves the loyalty route during settling; the next pin sees the route change.
 const route=await flow({routeAfter:2}).run();assert.deepEqual(route,{result:{status:'site-changed',phase:'initial-account',stage:'route-changed'},cleanupComplete:true});
 const replaced=await flow({documentAfter:3}).run();assert.deepEqual(replaced,{result:{status:'site-changed',phase:'initial-account',stage:'document-changing'},cleanupComplete:true});
 const cleanup=flow({cleanup:false}),answer=await cleanup.run();assert.deepEqual(answer,{result:{status:'cleanup-failed',phase:'cleanup'},cleanupComplete:false});
});

// v9 developer account-overview target.
test('overview reader adds finite identity-label, heading and control evidence without values',()=>{
 const f=page('<header role="banner"><nav><a href="/profile/en-US/account-overview?PRIVATE_QUERY">Sign In</a></nav></header><main><h2>MY ACCOUNT</h2>'+
  '<label for="m">Member ID</label><input id="m" value="PRIVATE123"><dl><dt>World of Hyatt Number</dt><dd>PRIVATE-456</dd></dl>'+
  '<div><span id="PRIVATE_ID">Member ID</span><span aria-labelledby="PRIVATE_ID">PRIVATE 789</span></div><x-host></x-host><button data-hidden>Sign Out</button></main>',hyattAccountOverviewUrl);
 try{
  f.document.querySelector('x-host')!.attachShadow({mode:'open'}).innerHTML='<span>World of Hyatt Number</span><b>PRIVATE999</b>';
  const result=f.overview()!;const {overview,...structure}=result;
  assert.ok(validHyattAccountStructure(structure,true),JSON.stringify(structure));assert.ok(validHyattAccountOverview(overview),JSON.stringify(overview));
  assert.equal(validHyattAccountStructure(structure),false,'overview-only route/target values are refused for loyalty structure');
  assert.equal(structure.samples[0]!.route,'account-overview');assert.deepEqual(structure.signatures.map(item=>item.target),['account-overview']);
  assert.deepEqual(overview,{
   memberId:{labels:'many',tags:['label','span'],shadow:false,labelControl:pairing('one',true),dtDd:pairing(),ariaLabelledby:pairing('one',false),adjacentSibling:pairing('many',false)},
   worldOfHyattNumber:{labels:'many',tags:['dt','span'],shadow:true,labelControl:pairing(),dtDd:pairing('one',true),ariaLabelledby:pairing(),adjacentSibling:pairing('one',true)},
   myAccountHeading:'one',myAccountControl:'none',signOut:'none'});
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|Member ID|World of Hyatt|MY ACCOUNT|hyatt\.com|\/profile/);
  assert.deepEqual(f.effects,{clicks:0,focus:0,input:0});
  // The loyalty call shape on the same document is unchanged: no overview key or overview-only values.
  const loyalty=f.run(hyattAccountOverviewUrl)!;assert.equal(Object.hasOwn(loyalty,'overview'),false);assert.ok(validHyattAccountStructure(loyalty));
  assert.equal(loyalty.samples[0]!.route,'other');assert.deepEqual(loyalty.signatures.map(item=>item.target),['same-origin-other']);
  assert.equal(f.overview(hyattAccountOverviewUrl+'?moved'),null,'a lost pin returns nothing');
 }finally{f.close();}
 const signedIn=page('<nav><a>My Account</a><button>Sign Out</button></nav><div role="heading">My Account</div>',hyattAccountOverviewUrl);
 try{const value=signedIn.overview()!.overview;assert.deepEqual([value.myAccountHeading,value.myAccountControl,value.signOut],['one','one','one']);assert.deepEqual(value.memberId,blankLabel());}finally{signedIn.close();}
 const deep=page('',hyattAccountOverviewUrl);
 try{for(let index=0;index<130;index++){const host=deep.document.createElement('x-host');deep.document.body.append(host);host.attachShadow({mode:'open'}).innerHTML='<label>Member ID</label>';}
  const limited=deep.overview()!;assert.equal(limited.limit,'traversal-limit');assert.deepEqual(limited.overview,overviewOf());}finally{deep.close();}
});

test('overview protocol: exact target, result binding, strict evidence and finite route reasons',()=>{
 const legacy={source:'hyatt',profile:'synthetic',action:'probe-form',automaticTimeoutMs:60000},scope={source:'hyatt' as const,profile:'synthetic'},overviewScope={...scope,target:'account-overview-structure' as const};
 assert.equal(validHyattFormProbeRequest({...legacy,target:'account-overview-structure'}),true);
 for(const value of [{...legacy,target:'account-overview-structure',url:hyattAccountOverviewUrl},{...legacy,target:hyattAccountOverviewUrl},{...legacy,target:'account-overview'}])assert.equal(validHyattFormProbeRequest(value),false,JSON.stringify(value));
 const structure:HyattAccountStructure={version:1,limit:'complete',stable:true,visibleSignIn:'none',accountMenu:'none',signedInControl:'none',signatures:[signature({target:'account-overview'}) as never],truncated:false,samples:[sampleOf({route:'account-overview'})]};
 const good={status:'account-overview-structure',structure,overviews:[overviewOf({myAccountHeading:'one'})],resources:resourcesOf()};
 const {navigation:_,...withoutNavigation}=resourcesOf();
 for(const bad of [{...good,resources:undefined},{status:good.status,structure,overviews:good.overviews},{...good,resources:{...resourcesOf(),extra:true}},{...good,resources:{...withoutNavigation,version:2}},{...good,resources:{...resourcesOf(),version:2}}])
  assert.equal(hyattFormProbeResultMatches(bad,overviewScope),false,'v16 requires the exact version 3 resource summary');
 assert.equal(hyattFormProbeResultMatches(good,overviewScope),true);
 for(const other of [scope,{...scope,target:'account-structure' as const},{...scope,target:'login-form' as const}])assert.equal(hyattFormProbeResultMatches(good,other),false,JSON.stringify(other));
 assert.equal(hyattFormProbeResultMatches({status:'account-structure',structure},{...scope,target:'account-structure'}),false,'overview-only values never in loyalty structure');
 assert.equal(hyattFormProbeResultMatches({status:'account-structure',structure:{...structure,signatures:[],samples:[sampleOf()]}},overviewScope),false);
 assert.equal(hyattFormProbeResultMatches({status:'session-present'},overviewScope),false);
 for(const bad of [{...good,overviews:[]},{...good,overviews:[overviewOf(),overviewOf()]},{...good,extra:true},{...good,overviews:[{...overviewOf(),text:'PRIVATE'}]}])
  assert.equal(hyattFormProbeResultMatches(bad,overviewScope),false,JSON.stringify(bad).slice(0,120));
 // Route stages: overview target only, finite enum only.
 assert.equal(hyattFormProbeResultMatches({status:'site-changed',phase:'initial-account',stage:'overview-route-login-path'},overviewScope),true);
 assert.equal(hyattFormProbeResultMatches({status:'site-changed',phase:'initial-account',stage:'overview-route-login-path'},{...scope,target:'account-structure'}),false);
 assert.equal(hyattFormProbeResultMatches({status:'site-changed',phase:'initial-account',stage:'overview-route-PRIVATE'},overviewScope),false);
 // Evidence validator: exact keys, enum tags in order, no `valid` without a match.
 const label=blankLabel();
 assert.equal(validHyattAccountOverview(overviewOf({memberId:{...label,labels:'one',tags:['label','span'],labelControl:pairing('one',true)}})),true);
 for(const bad of [{...label,tags:['span','label'],labels:'one'},{...label,tags:['label','label'],labels:'one'},{...label,tags:['PRIVATE'],labels:'one'},{...label,tags:['span']},{...label,shadow:true},
  {...label,dtDd:pairing('one',true)},{...label,labelControl:{count:'none',valid:true}},{...label,labels:'two'},{...label,value:'PRIVATE'},{...label,labelControl:{count:'one',valid:true,text:'PRIVATE'}}])
  assert.equal(validHyattAccountOverview(overviewOf({memberId:bad as never})),false,JSON.stringify(bad));
 assert.equal(validHyattAccountOverview({...overviewOf(),myAccountHeading:'PRIVATE'}),false);
 // The classifier returns a fixed reason, never the URL.
 const cases:[string,string][]=[[hyattTraditionalLoginUrl,'login-path'],['https://www.hyatt.com/en-US/member/sign-in/traditional?returnUrl=PRIVATE','login-path'],['https://www.hyatt.com/loyalty/en-US','path-mismatch'],
  [hyattAccountOverviewUrl+'?PRIVATE=1','query-mismatch'],[hyattAccountOverviewUrl+'#PRIVATE','fragment-present'],['https://other.example/profile/en-US/account-overview','origin-mismatch'],
  ['https://user:PRIVATE@www.hyatt.com/profile/en-US/account-overview','origin-mismatch'],['not a url','url-invalid'],['https://WWW.HYATT.COM/profile/en-US/account-overview','route-noncanonical']];
 for(const [url,reason] of cases)assert.equal(hyattOverviewRouteReason(url),reason,url);
});

test('overview flow opens the fixed overview route, takes six pinned reads with evidence, and cleans up',async()=>{
 const evidence=overviewOf({myAccountHeading:'one'}),resources=resourcesOf({timeline:'available',entries:'10-99',requests:[{initiator:'fetch',scope:'same-origin',path:'profile',status:401,duration:'100-499',count:'1-9'}],
  navigation:navigationOf({state:'matched',status:200,type:'navigate',transfer:'1-1023',encoded:'1-1023',decoded:'1-1023',worker:false,redirects:'none'})});
 const f=flow({overview:true,evidence,resources}),answer=await f.run();
 assert.deepEqual(answer,{result:{status:'account-overview-structure',structure:{...f.base,stable:true,samples:Array.from({length:6},()=>sampleOf())},overviews:Array.from({length:6},()=>evidence),resources},cleanupComplete:true});
 assert.deepEqual(f.calls,['initialize','open-overview',...Array.from({length:6},()=>'structure'),'resources']);assert.deepEqual(f.counts(),{reads:6,closed:1});
 assert.ok(hyattFormProbeResultMatches(answer.result,{source:'hyatt',profile:'synthetic',target:'account-overview-structure'}));
 // A transient redirect that then commits to the exact route is not reported.
 const transient=await flow({overview:true,tab:gets=>({url:gets<=1?hyattTraditionalLoginUrl:hyattAccountOverviewUrl})}).run();assert.equal(transient.result.status,'account-overview-structure');
 // The loyalty target never opens the overview route.
 const loyalty=flow();await loyalty.run();assert.deepEqual(loyalty.calls.slice(0,2),['initialize','open']);
});

test('overview flow reports a settled or late redirect only as a finite route reason and never reads the structure there',async()=>{
 const login='https://www.hyatt.com/en-US/member/sign-in/traditional?returnUrl=PRIVATE_RETURN';
 for(const [url,stage] of [[login,'overview-route-login-path'],['https://www.hyatt.com/PRIVATE/path','overview-route-path-mismatch'],[hyattAccountOverviewUrl+'?PRIVATE=1','overview-route-query-mismatch']] as const){
  const f=flow({overview:true,tab:()=>({url})}),answer=await f.run();
  assert.deepEqual(answer,{result:{status:'site-changed',phase:'initial-account',stage},cleanupComplete:true});
  assert.deepEqual(f.counts(),{reads:0,closed:1});assert.deepEqual(f.calls,['initialize','open-overview']);assert.doesNotMatch(JSON.stringify(answer),/PRIVATE|hyatt\.com/);
 }
 // Still loading at another route until the settle budget ends: timeout with the last reason.
 const loading=flow({overview:true,tab:()=>({url:login,status:'loading'})}),slow=await loading.run();
 assert.deepEqual(slow,{result:{status:'timeout',phase:'initial-account',stage:'overview-route-login-path'},cleanupComplete:true});assert.equal(loading.counts().reads,0);
 // Never committed anywhere: the unchanged document-changing timeout.
 const blank=await flow({overview:true,tab:()=>({url:'about:blank'})}).run();assert.deepEqual(blank,{result:{status:'timeout',phase:'initial-account',stage:'document-changing'},cleanupComplete:true});
 // A redirect after the document was pinned fails the next pin with its reason.
 const late=flow({overview:true,tab:gets=>({url:gets>=5?login:hyattAccountOverviewUrl})}),moved=await late.run();
 assert.deepEqual(moved,{result:{status:'site-changed',phase:'initial-account',stage:'overview-route-login-path'},cleanupComplete:true});assert.equal(late.counts().reads,0);assert.equal(late.counts().closed,1);
 // Missing or malformed evidence fails closed; cleanup failure dominates.
 for(const evidence of [null,{...overviewOf(),text:'PRIVATE'}]){const bad=await flow({overview:true,evidence}).run();assert.deepEqual(bad,{result:{status:'site-changed',phase:'initial-account',stage:'document-changing'},cleanupComplete:true});}
 const cleanup=await flow({overview:true,cleanup:false}).run();assert.deepEqual(cleanup,{result:{status:'cleanup-failed',phase:'cleanup'},cleanupComplete:false});
 // A lost or malformed resource summary fails closed after all reads.
 for(const resources of [null,{...resourcesOf(),scripts:{paths:['/profile/PRIVATE123/app.js'],hosts:[],redacted:'none',nextRedacted:'none',truncated:false}}]){
  const g=flow({overview:true,resources}),bad=await g.run();
  assert.deepEqual(bad,{result:{status:'site-changed',phase:'initial-account',stage:'document-changing'},cleanupComplete:true});assert.equal(g.calls.at(-1),'resources');assert.doesNotMatch(JSON.stringify(bad),/PRIVATE/);
 }
});

// v10 component/resource summary: serialized reader under jsdom with a stubbed
// resource timeline; no request is made.
const builtResources=buildSync({entryPoints:[fileURLToPath(new URL('../src/hotel/hyatt-overview-resources-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',globalName:'resources',logLevel:'silent'}),resourceContext=vm.createContext({});
vm.runInContext(builtResources.outputFiles[0]!.text,resourceContext);const resourcesSerialized=vm.runInContext('resources.hyattOverviewResourcesPage.toString()',resourceContext) as string;assert.doesNotMatch(resourcesSerialized,/__name|__objRest|resources\./);
function resourcePage(html:string,timeline:'throw'|unknown[]|undefined,navigation:'throw'|unknown=[]){
 const dom=new JSDOM('<body>'+html+'</body>',{url:hyattAccountOverviewUrl,runScripts:'outside-only'}),w=dom.window,effects={fetch:0,clicks:0},types:string[]=[];
 Object.defineProperty(w,'TextEncoder',{value:TextEncoder});
 Object.defineProperty(w,'fetch',{value:()=>{effects.fetch++;throw Error('no request');}});w.XMLHttpRequest=function(){effects.fetch++;throw Error('no request');} as never;
 for(const key of ['localStorage','sessionStorage'])Object.defineProperty(w,key,{get(){throw Error('private state forbidden');}});
 Object.defineProperty(w.document,'cookie',{get(){throw Error('cookie forbidden');},configurable:true});
 w.document.addEventListener('click',()=>{effects.clicks++;},true);
 // Only the resource and navigation timelines are ever requested.
 Object.defineProperty(w.performance,'getEntriesByType',{configurable:true,value:(type:string)=>{
  types.push(type);assert.ok(type==='resource'||type==='navigation',type);const value=type==='resource'?timeline:navigation;if(value==='throw')throw Error('unavailable');return value;}});
 if(timeline===undefined)Object.defineProperty(w.performance,'getEntriesByType',{configurable:true,value:undefined});
 const fn=vm.runInContext('('+resourcesSerialized+')',dom.getInternalVMContext());
 return {window:w,document:w.document,effects,types,run:(href=hyattAccountOverviewUrl)=>JSON.parse(JSON.stringify(fn(href))) as HyattOverviewResources|null,close:()=>w.close()};
}
test('resource reader reports tags, safe script paths, hostnames and classified request groups without values',()=>{
 const entry=(initiatorType:string,name:string,responseStatus:unknown,duration:number)=>({initiatorType,name,responseStatus,duration});
 const timeline=[
  entry('fetch','https://www.hyatt.com/profile/api/PRIVATE123/account?token=PRIVATE',401,120),entry('fetch','https://www.hyatt.com/profile/api/PRIVATE456/account?token=PRIVATE',401,150),
  entry('xmlhttprequest','https://api.hyatt.com/auth/session?PRIVATE=1',403,30),entry('fetch','https://tracker.example/PRIVATE/collect',0,3000),entry('fetch','https://www.hyatt.com/PRIVATE-thing',undefined,Number.NaN),
  entry('script','https://www.hyatt.com/hds/static/elements/0.35.0/bellhop/p-ea042b0b.js?PRIVATE=1',200,10),entry('img','https://www.hyatt.com/PRIVATE.png',200,10),
 ];
 const f=resourcePage('<hds-header></hds-header><hds-header></hds-header><x-ready></x-ready><x-private_1></x-private_1><script src="/profile/static/app.js?PRIVATE=1#frag"></script>'+
  '<script src="/profile/PRIVATE12345/app.js"></script><script src="https://cdn.example/PRIVATE/lib.js"></script><script src="javascript:PRIVATE()"></script><script>PRIVATE inline</script>',timeline);
 try{
  f.window.customElements.define('x-ready',class extends f.window.HTMLElement{});f.document.querySelector('x-ready')!.attachShadow({mode:'open'});
  const result=f.run()!;assert.ok(validHyattOverviewResources(result),JSON.stringify(result));
  // jsdom's `:defined` support varies; the reader then reports `none`, never a value.
  const pending=result.components.tags[0]?.undefined;assert.ok(pending==='1-9'||pending==='none');
  assert.deepEqual(result.components,{tags:[{name:'hds-header',count:'1-9',undefined:pending,openRoot:'none'},{name:'x-ready',count:'1-9',undefined:'none',openRoot:'1-9'}],invalidNames:'1-9',truncated:false,limit:'complete'});
  assert.deepEqual(result.scripts,{paths:['/hds/static/elements/0.35.0/bellhop/p-ea042b0b.js','/profile/static/app.js'],hosts:['cdn.example'],redacted:'1-9',nextRedacted:'none',truncated:false});
  assert.equal(result.timeline,'available');assert.equal(result.entries,'1-9');assert.equal(result.possiblyTruncated,false);assert.equal(result.requestsTruncated,false);
  assert.deepEqual(result.requests,[
   {initiator:'fetch',scope:'same-origin',path:'account',status:401,duration:'100-499',count:'1-9'},
   {initiator:'xmlhttprequest',scope:'hyatt-subdomain',path:'session',status:403,duration:'under-100',count:'1-9'},
   {initiator:'fetch',scope:'same-origin',path:'other',status:'unavailable',duration:'unavailable',count:'1-9'},
   {initiator:'fetch',scope:'other',path:'other',status:0,duration:'2000-plus',count:'1-9'},
  ]);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|token|tracker|api\.hyatt|frag|inline/);assert.deepEqual(f.effects,{fetch:0,clicks:0});
  assert.equal(f.run(hyattAccountOverviewUrl+'?moved'),null,'a lost pin returns nothing');
 }finally{f.close();}
});
test('resource reader reports unavailable, empty and possibly truncated timelines and stays within its byte budget',()=>{
 for(const [timeline,state,entries] of [['throw','unavailable','unavailable'],[undefined,'unavailable','unavailable'],[[],'empty','none']] as const){
  const f=resourcePage('<script src="/hds/a.js"></script>',timeline as never);
  try{const result=f.run()!;assert.ok(validHyattOverviewResources(result));assert.equal(result.timeline,state);assert.equal(result.entries,entries);assert.deepEqual(result.requests,[]);assert.deepEqual(result.scripts.paths,['/hds/a.js'],'DOM scripts are still reported');}finally{f.close();}
 }
 const many=Array.from({length:260},(_,index)=>({initiatorType:'fetch',name:`https://www.hyatt.com/p${index}`,responseStatus:100+index,duration:1}));
 let html='';for(let index=0;index<40;index++)html+=`<script src="/static/bundle/chunk-${'a'.repeat(100)}-${index}.js"></script><x-tag${index}-el></x-tag${index}-el>`;
 const f=resourcePage(html,many,[{entryType:'navigation',name:hyattAccountOverviewUrl,responseStatus:200,type:'navigate',transferSize:99999,encodedBodySize:99999,decodedBodySize:999999,workerStart:12.5,redirectCount:3}]);
 try{
  const result=f.run()!;assert.ok(validHyattOverviewResources(result),String(JSON.stringify(result).length));assert.equal(result.possiblyTruncated,true);assert.equal(result.entries,'100-999');
  assert.deepEqual(result.navigation,{state:'matched',status:200,type:'navigate',transfer:'16384-plus',encoded:'16384-plus',decoded:'16384-plus',worker:true,redirects:'many'},'the byte budget never drops navigation');
  assert.equal(result.requests.length<=24,true);assert.equal(result.requestsTruncated,true);assert.equal(result.scripts.truncated,true);assert.equal(result.components.tags.length,12);assert.equal(result.components.truncated,true);
  assert.ok(new TextEncoder().encode(JSON.stringify(result)).byteLength<=6144);
 }finally{f.close();}
});
test('resource validator rejects unsafe paths, names, hosts, statuses and inconsistent timelines',()=>{
 assert.ok(validHyattOverviewResources(resourcesOf()));
 for(const path of ['/hds/static/elements/0.35.0/bellhop/p-ea042b0b.js','/a.mjs'])assert.equal(hyattSafeScriptPath(path),true,path);
 for(const path of ['/profile/PRIVATE12345/app.js','/u/john.doe@x/app.js','/a.js?x=1','/a.js#x','relative.js','/a.css','/'+'a/'.repeat(80)+'b.js','/%2e%2e/a.js'])assert.equal(hyattSafeScriptPath(path),false,path);
 const request={initiator:'fetch',scope:'same-origin',path:'account',status:401,duration:'under-100',count:'1-9'};
 const available=(patch:Record<string,unknown>)=>resourcesOf({timeline:'available',entries:'1-9',...patch} as never);
 assert.ok(validHyattOverviewResources(available({requests:[request]})));
 for(const bad of [
  available({requests:[{...request,status:99}]}),available({requests:[{...request,status:600}]}),available({requests:[{...request,status:401.5}]}),available({requests:[{...request,path:'/profile/api'}]}),
  available({requests:[{...request,url:'PRIVATE'}]}),available({requests:[request,{...request,count:'10-99'}]}),available({entries:'none'}),
  resourcesOf({requests:[request] as never}),resourcesOf({timeline:'unavailable',entries:'none'}),resourcesOf({possiblyTruncated:true}),
  resourcesOf({components:{tags:[{name:'Not-Valid',count:'1-9',undefined:'none',openRoot:'none'}],invalidNames:'none',truncated:false,limit:'complete'}}),
  resourcesOf({components:{tags:[{name:'x-a',count:'none',undefined:'none',openRoot:'none'}],invalidNames:'none',truncated:false,limit:'complete'}}),
  resourcesOf({scripts:{paths:[],hosts:['www.hyatt.com'],redacted:'none',nextRedacted:'none',truncated:false}}),resourcesOf({scripts:{paths:[],hosts:['PRIVATE host'],redacted:'none',nextRedacted:'none',truncated:false}}),
  resourcesOf({scripts:{paths:[],hosts:Array.from({length:9},(_,index)=>`h${index}.example`),redacted:'none',nextRedacted:'none',truncated:true}}),{...resourcesOf(),version:1},
  resourcesOf({scripts:{paths:[],hosts:[],redacted:'none',nextRedacted:'PRIVATE',truncated:false} as never}),resourcesOf({scripts:{paths:[],hosts:[],redacted:'none',truncated:false} as never}),
 ])assert.equal(validHyattOverviewResources(bad),false,JSON.stringify(bad).slice(0,160));
});

// v16 navigation metadata: one entry named exactly the pinned URL, finite fields only.
test('navigation reader reports finite metadata of the exact navigation entry only',()=>{
 const base={entryType:'navigation',name:hyattAccountOverviewUrl,responseStatus:200,type:'navigate',transferSize:640,encodedBodySize:0,decodedBodySize:0,workerStart:0,redirectCount:0};
 const read=(navigation:unknown)=>{const f=resourcePage('<script src="/hds/a.js"></script>',[],navigation);try{const result=f.run()!;assert.ok(validHyattOverviewResources(result),JSON.stringify(result));
  assert.deepEqual(result.scripts.paths,['/hds/a.js'],'the resource summary is unchanged');assert.deepEqual([...new Set(f.types)].sort(),['navigation','resource']);assert.deepEqual(f.effects,{fetch:0,clicks:0});
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|hyatt\.com/);return result.navigation;}finally{f.close();}};
 assert.deepEqual(read([base]),{state:'matched',status:200,type:'navigate',transfer:'1-1023',encoded:'zero',decoded:'zero',worker:false,redirects:'none'});
 // States: unavailable, absent and mismatch carry no metadata.
 const missing=(state:string)=>navigationOf({state:state as never});
 assert.deepEqual(read('throw'),missing('unavailable'));assert.deepEqual(read({length:1}),missing('unavailable'));assert.deepEqual(read([]),missing('absent'));
 for(const value of [[base,base],[{...base,name:hyattAccountOverviewUrl+'?PRIVATE=1'}],[{...base,name:'https://www.hyatt.com/PRIVATE'}],[{...base,entryType:'resource'}],[null],['PRIVATE']])
  assert.deepEqual(read(value),missing('mismatch'),JSON.stringify(value));
 // Status: integer 100..599 only.
 for(const [code,expected] of [[100,100],[599,599],[403,403],[0,'unavailable'],[99,'unavailable'],[600,'unavailable'],[200.5,'unavailable'],['200','unavailable'],[undefined,'unavailable'],[Number.NaN,'unavailable']] as const)
  assert.equal(read([{...base,responseStatus:code}]).status,expected,String(code));
 // Type: fixed enum.
 for(const [kind,expected] of [['reload','reload'],['back_forward','back-forward'],['prerender','prerender'],['PRIVATE','other'],[undefined,'unavailable'],[1,'unavailable']] as const)
  assert.equal(read([{...base,type:kind}]).type,expected,String(kind));
 // Sizes: finite non-negative integers, bucketed.
 for(const [size,expected] of [[0,'zero'],[1,'1-1023'],[1023,'1-1023'],[1024,'1024-16383'],[16383,'1024-16383'],[16384,'16384-plus'],[-1,'unavailable'],[Number.NaN,'unavailable'],[Number.POSITIVE_INFINITY,'unavailable'],[1.5,'unavailable'],['10','unavailable'],[undefined,'unavailable']] as const){
  const result=read([{...base,transferSize:size,encodedBodySize:size,decodedBodySize:size}]);assert.deepEqual([result.transfer,result.encoded,result.decoded],[expected,expected,expected],String(size));
 }
 for(const [start,expected] of [[0,false],[5,true],[0.25,true],[-1,'unavailable'],[Number.NaN,'unavailable'],[undefined,'unavailable']] as const)assert.equal(read([{...base,workerStart:start}]).worker,expected,String(start));
 for(const [count,expected] of [[0,'none'],[1,'one'],[2,'many'],[7,'many'],[-1,'unavailable'],[1.5,'unavailable'],[undefined,'unavailable']] as const)assert.equal(read([{...base,redirectCount:count}]).redirects,expected,String(count));
 // A lost pin still returns nothing.
 const f=resourcePage('',[],[base]);try{assert.equal(f.run(hyattAccountOverviewUrl+'?moved'),null);}finally{f.close();}
});
test('navigation validator accepts only finite, consistent metadata',()=>{
 const matched=navigationOf({state:'matched',status:200,type:'navigate',transfer:'zero',encoded:'1-1023',decoded:'16384-plus',worker:true,redirects:'one'});
 for(const navigation of [matched,navigationOf({state:'matched'}),navigationOf(),navigationOf({state:'mismatch'}),navigationOf({state:'unavailable'})])assert.ok(validHyattOverviewResources(resourcesOf({navigation})),JSON.stringify(navigation));
 for(const navigation of [
  {...matched,status:99},{...matched,status:600},{...matched,status:200.5},{...matched,status:'200'},{...matched,status:0},{...matched,type:'back_forward'},{...matched,transfer:640},{...matched,decoded:'small'},
  {...matched,worker:'yes'},{...matched,redirects:2},{...matched,url:'PRIVATE'},{...matched,state:'PRIVATE'},navigationOf({state:'absent',status:200}),navigationOf({state:'mismatch',worker:false}),
  navigationOf({state:'unavailable',decoded:'zero'}),(({redirects:_,...rest})=>rest)(matched),null,
 ])assert.equal(validHyattOverviewResources(resourcesOf({navigation:navigation as never})),false,JSON.stringify(navigation));
 assert.equal(validHyattOverviewResources({...resourcesOf(),version:2}),false);
});

test('v11 Next.js script grammar: exact prefixes, matched dynamic segments and route groups only',()=>{
 for(const path of ['/_next/static/abcDEF123_-xyz/_buildManifest.js','/profile/_next/static/chunks/pages/account-overview-0a1b2c3d.js',
  '/profile/_next/static/chunks/app/%5Blocale%5D/(account)/account-overview/page-0a1b2c.js','/_next/static/chunks/pages/%5B...slug%5D-0a1b.js',
  '/_next/static/chunks/pages/%5b%5b...slug%5d%5d.js','/_next/static/chunks/9502.68118f0803a2f065.js','/_next/static/chunks/webpack-3bb41896a7cfdd6e.js'])
  assert.equal(hyattNextScriptPath(path)&&hyattSafeScriptPath(path),true,path);
 for(const path of ['/other/_next/static/chunks/a.js','/profile/en-US/_next/static/a.js','/_next/data/build/profile.json','/_next/data/build/a.js','/_next/image/a.js','/_next/static/chunks/a.css',
  '/_next/static/chunks/%5Blocale/a.js','/_next/static/chunks/locale%5D/a.js','/_next/static/chunks/%5Blocale%5D%5D/a.js','/_next/static/chunks/%5B%5Bslug%5D%5D/a.js','/_next/static/chunks/%5Ba%5D%5Bb%5D.js',
  '/_next/static/chunks/%2F/a.js','/_next/static/chunks/a%20b.js','/_next/static/%2e%2e/a.js','/_next/static/../a.js','/_next/static/chunks/(group/a.js','/_next/static/chunks/a.js?x=1','/_next/static/chunks/a.js#x',
  '/_next/static/'+'d/'.repeat(7)+'a.js','/_next/static/chunks/'+'a'.repeat(140)+'.js','_next/static/chunks/a.js'])
  assert.equal(hyattSafeScriptPath(path),false,path);
});

test('v11 reader ranks Next.js manifests and route chunks first and counts unsafe _next paths separately',()=>{
 const f=resourcePage('<script src="/profile/_next/static/chunks/zzz-abc.js"></script><script src="/profile/_next/static/chunks/main-abc.js?PRIVATE=1"></script>'+
  '<script src="/profile/_next/static/chunks/app/%5Blocale%5D/account-overview/page-abc.js"></script><script src="/profile/_next/static/BUILDID123/_buildManifest.js"></script>'+
  '<script src="/profile/_next/static/chunks/%5BPRIVATE/x.js"></script><script src="/profile/_next/data/PRIVATE/x.json"></script><script src="/PRIVATE123/x.js"></script>',[]);
 try{
  const result=f.run()!;assert.ok(validHyattOverviewResources(result),JSON.stringify(result));
  assert.deepEqual(result.scripts,{paths:['/profile/_next/static/BUILDID123/_buildManifest.js','/profile/_next/static/chunks/app/%5Blocale%5D/account-overview/page-abc.js',
   '/profile/_next/static/chunks/main-abc.js','/profile/_next/static/chunks/zzz-abc.js'],hosts:[],redacted:'1-9',nextRedacted:'1-9',truncated:false});
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|json/);
 }finally{f.close();}
 let html='<script src="/_next/static/build1/_buildManifest.js"></script><script src="/_next/static/chunks/pages/account-overview-abc.js"></script>';
 for(let index=0;index<40;index++)html+=`<script src="/_next/static/chunks/c${index}-${'a'.repeat(90)}.js"></script>`;
 const many=resourcePage(html,[]);
 try{
  const result=many.run()!;assert.ok(validHyattOverviewResources(result));assert.equal(result.scripts.truncated,true);assert.equal(result.scripts.paths.length,32);
  assert.deepEqual(result.scripts.paths.slice(0,2),['/_next/static/build1/_buildManifest.js','/_next/static/chunks/pages/account-overview-abc.js'],'truncation keeps the highest-ranked paths');
 }finally{many.close();}
});
