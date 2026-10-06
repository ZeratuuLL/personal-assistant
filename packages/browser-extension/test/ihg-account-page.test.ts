import {ihgActivationHeader} from '../src/hotel/ihg-activation-page.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {ihgAccountPage,ihgAccountDocument,ihgHomeURL,validIhgAccountPageResult,ihgSiteInactiveIdentity} from '../src/hotel/ihg-account-page.js';

async function fixture(html:string,run:(window:any)=>Promise<void>,url=ihgHomeURL){
 const dom=new JSDOM(html,{url}),window=dom.window;
 window.HTMLElement.prototype.getClientRects=function(){return this.closest('[hidden]')?[]:[{}] as any;};
 // JSDOM has no layout-based innerText: render only text outside [hidden] containers.
 Object.defineProperty(window.HTMLElement.prototype,'innerText',{configurable:true,get(){
  const walker=window.document.createTreeWalker(this,window.NodeFilter.SHOW_TEXT),parts:string[]=[];
  for(let node=walker.nextNode();node;node=walker.nextNode())if(!node.parentElement?.closest('[hidden]'))parts.push(node.textContent??'');
  return parts.join(' ');
 }});
 const before=new Map<string,PropertyDescriptor|undefined>();
 for(const [key,value] of Object.entries({window,document:window.document,location:window.location,getComputedStyle:window.getComputedStyle.bind(window)})){
  before.set(key,Object.getOwnPropertyDescriptor(globalThis,key));Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
 }
 try{await run(window);}finally{for(const [key,value] of before){if(value)Object.defineProperty(globalThis,key,value);else delete (globalThis as any)[key];}window.close();}
}

// v13: the observed native IHG account anchors (live structure reads), inside a header.
const nativeIn='<a class="logIn-link login-signin" role="button" aria-haspopup="dialog">Sign In</a>';
const nativeOut='<a class="logIn-link logOut login-signout">Sign Out</a>';
const header=(inner:string)=>`<header class="site-header">${inner}</header>`;
const signedIn=header(nativeOut),signedOut=header(nativeIn),both=header(nativeIn+nativeOut);
// v14: the observed post-sign-out anchor: aria-label "Account Home", rendered text
// "Sign in", with a stale hidden duplicate and a hidden member name in its DOM text.
const fallbackIn='<a class="logIn-link logIn-block login-signin" role="button" aria-label="Account Home"><span>Sign in</span><span hidden>Sign in</span><span hidden>PRIVATE Jane</span></a>';
const fallbackOut=header(fallbackIn);

test('password forms are a named negative while a sign-in shell waits for registered SDK state',async()=>{
 await fixture('<input type="password" value="PRIVATE">',async window=>{
  Object.defineProperty(window,'gigya',{get(){assert.fail('Password surfaces must not read the SDK');}});
  assert.deepEqual(await ihgAccountPage(ihgHomeURL,'inspect'),{state:'signed-out',stage:'ihg-password-visible'});
 });
 // A conflicting native sign-out keeps a password surface uncertain; the password check stays page-wide.
 await fixture('<div role="dialog"><input type="password"></div>'+signedIn,async()=>{
  assert.deepEqual(await ihgAccountPage(ihgHomeURL,'inspect'),{state:'pending',stage:'ihg-signin-signout-conflict'});
 });
 await fixture(signedOut,async window=>{
  window.gigya={accounts:{}};assert.deepEqual(await ihgAccountPage(ihgHomeURL,'inspect'),{state:'pending',stage:'ihg-sdk-accounts-missing'});
 });
});

test('a missing SDK is pending with a fixed stage whatever sign-in or sign-out controls are visible',async()=>{
 for(const html of [signedOut,signedIn,both,'<main>Shell</main>'])
  for(const [readyState,stage] of [['loading','ihg-sdk-missing-loading'],['interactive','ihg-sdk-missing-loading'],['complete','ihg-sdk-missing-complete']] as const)
   await fixture(html,async window=>{
    Object.defineProperty(window.document,'readyState',{get:()=>readyState,configurable:true});
    const result=await ihgAccountPage(ihgHomeURL,'inspect');assert.deepEqual(result,{state:'pending',stage},html+' '+readyState);assert.ok(validIhgAccountPageResult(result,'inspect'));
   });
 // The SDK present without the accounts API is its own stage.
 for(const gigya of [{},{accounts:null},{accounts:{getAccountInfo:null}}])await fixture(signedOut,async window=>{
  window.gigya=gigya;assert.deepEqual(await ihgAccountPage(ihgHomeURL,'inspect'),{state:'pending',stage:'ihg-sdk-accounts-missing'});
 });
});

// v12: a registered SDK identity alone is never an IHG site session.
const registered=(window:any,change?:()=>void)=>{
 let calls=0;const accounts={getAccountInfo(options:any){assert.equal(this,accounts);calls++;const answer=()=>options.callback({errorCode:0,UID:'synthetic-opaque-uid',isRegistered:true,profile:{email:'PRIVATE'}});if(change)queueMicrotask(()=>{change();answer();});else answer();}};
 window.gigya={accounts};return ()=>calls;
};
test('a registered SDK identity is a site session only with the stable visible native header sign-out and no native Sign In',async()=>{
 const authenticated={state:'authenticated',identity:'synthetic-opaque-uid'},inactive={state:'signed-out',stage:'ihg-sdk-site-inactive',identity:'synthetic-opaque-uid'};
 const unverified={state:'pending',stage:'ihg-site-session-unverified'},conflict={state:'pending',stage:'ihg-signin-signout-conflict'};
 for(const [html,expected] of [
  [signedIn,authenticated],[header('<a class="login-signout" aria-label="Log out">Account</a>'),authenticated],[`<div role="banner">${nativeOut}</div>`,authenticated],
  // The live v5 shape: native header sign-out plus an unrelated class-less Sign In outside the header.
  [signedIn+'<main><a>Sign In</a></main>',authenticated],
  [signedOut,inactive],[header('<a class="login-signin">Sign In / Join for free</a>'),inactive],
  // The cap 4 shape: native header Sign In, sign-out only in a hidden mobile menu.
  [header(`<nav hidden>${nativeOut}</nav>`+nativeIn),inactive],
  [both,conflict],
  // Never a session or a native negative: hidden or missing hooks, matching text without
  // a hook, hooks outside a header, a hidden header, leaf text or page-wide controls.
  ['<main>Welcome back</main>',unverified],[header('<span hidden>Sign Out</span>'),unverified],
  [header('<a>Sign Out</a><button>Sign out</button>'),unverified],[header('<a>Sign In</a>'),unverified],
  [`<main>${nativeOut}</main>`,unverified],[`<footer>${nativeIn}</footer>`,unverified],[`<header hidden>${nativeOut}</header>`,unverified],
  ['<div><span>Sign Out</span></div>',unverified],['<button>Sign out</button><a>Sign In / Join for free</a>',unverified],
  [header('<button class="login-signout">Sign Out</button>'),unverified],[header('<a class="login-signout">Sign out of all devices</a>'),unverified],
 ] as const)await fixture(html,async window=>{
  const calls=registered(window),result=await ihgAccountPage(ihgHomeURL,'inspect');
  assert.deepEqual(result,expected,html);assert.equal(calls(),1);assert.ok(validIhgAccountPageResult(result,'inspect'),html);assert.equal(JSON.stringify(result).includes('PRIVATE'),false);
 });
});
test('native controls that appear, disappear or change around the SDK read stay pending',async()=>{
 for(const [before,after] of [['<main>Shell</main>',signedOut],['<main>Shell</main>',signedIn],[signedOut,signedIn],[signedIn,'<main>Shell</main>'],[signedIn,signedOut],[signedIn,header('<a>Sign Out</a>')]] as const)
  await fixture(before,async window=>{
   registered(window,()=>{window.document.body.innerHTML=after;});
   assert.deepEqual(await ihgAccountPage(ihgHomeURL,'inspect'),{state:'pending',stage:'ihg-controls-changed'},before+' -> '+after);
  });
 await fixture(signedOut,async window=>{
  registered(window,()=>{window.document.body.innerHTML=both;});
  assert.deepEqual(await ihgAccountPage(ihgHomeURL,'inspect'),{state:'pending',stage:'ihg-signin-signout-conflict'});
 });
 // An unrelated page-wide Sign In appearing around the read changes nothing.
 await fixture(signedIn,async window=>{
  registered(window,()=>{window.document.body.insertAdjacentHTML('beforeend','<div role="dialog"><a>Sign In</a></div>');});
  assert.deepEqual(await ihgAccountPage(ihgHomeURL,'inspect'),{state:'authenticated',identity:'synthetic-opaque-uid'});
 });
});
test('the rendered fallback Sign In corroborates SDK anonymous and SDK-only answers and never authenticates',async()=>{
 const anonymous=(window:any,change?:()=>void)=>{window.gigya={accounts:{getAccountInfo({callback}:any){const answer=()=>callback({errorCode:403005,errorMessage:'PRIVATE'});if(change)queueMicrotask(()=>{change();answer();});else answer();}}};};
 // Anonymous SDK + stable fallback (no sign-out) is a named negative.
 await fixture(fallbackOut,async window=>{anonymous(window);const result=await ihgAccountPage(ihgHomeURL,'inspect');assert.deepEqual(result,{state:'signed-out',stage:'ihg-sdk-unauthorized'});assert.doesNotMatch(JSON.stringify(result),/PRIVATE|Jane/);});
 // Never a negative: a native sign-out beside it, other wording, a visible name, repeated Sign In, no hook, outside a header, a hidden header.
 for(const html of [header(fallbackIn+nativeOut),header('<a class="login-signin" aria-label="Account">Sign in</a>'),header('<a class="login-signin" aria-label="account home">Sign in</a>'),
  header('<a class="login-signin" aria-label="Account Home"><span>Sign in</span><span>PRIVATE Jane</span></a>'),header('<a class="login-signin" aria-label="Account Home"><span>Sign in</span><span>Sign in</span></a>'),
  header('<a aria-label="Account Home">Sign in</a>'),`<main>${fallbackIn}</main>`,`<header hidden>${fallbackIn}</header>`,header('<a class="login-signin" aria-label="Account Home">Sign out</a>')])
  await fixture(html,async window=>{anonymous(window);assert.deepEqual(await ihgAccountPage(ihgHomeURL,'inspect'),{state:'site-changed',stage:'member-identity-invalid'},html);});
 // The anonymous fallback must hold after the SDK read as well.
 await fixture(fallbackOut,async window=>{anonymous(window,()=>{window.document.body.innerHTML='<main>Shell</main>';});assert.deepEqual(await ihgAccountPage(ihgHomeURL,'inspect'),{state:'site-changed',stage:'member-identity-invalid'});});
 await fixture(fallbackOut,async window=>{anonymous(window,()=>{window.document.body.innerHTML=header(fallbackIn+nativeOut);});assert.deepEqual(await ihgAccountPage(ihgHomeURL,'inspect'),{state:'site-changed',stage:'member-identity-invalid'});});
 // v15: a registered identity with only a stable fallback is the same SDK-only signed-out
 // class as a strict Sign In (never authenticated). The reader's internal answer keeps the
 // SDK identity for the bound-proof check; no rendered label or hidden name leaves.
 await fixture(fallbackOut,async window=>{
  const calls=registered(window),result=await ihgAccountPage(ihgHomeURL,'inspect');
  assert.deepEqual(result,{state:'signed-out',stage:'ihg-sdk-site-inactive',identity:'synthetic-opaque-uid'});assert.equal(calls(),1);
  assert.ok(validIhgAccountPageResult(result,'inspect'));assert.equal(ihgSiteInactiveIdentity(result as any),'synthetic-opaque-uid');assert.doesNotMatch(JSON.stringify(result),/PRIVATE|Jane|Sign in|Account Home/);
 });
 // With a sign-out it conflicts; near-miss anchors are not a fallback and stay unverified.
 await fixture(header(fallbackIn+nativeOut),async window=>{registered(window);assert.deepEqual(await ihgAccountPage(ihgHomeURL,'inspect'),{state:'pending',stage:'ihg-signin-signout-conflict'});});
 for(const html of [header('<a class="login-signin" aria-label="Account Home">Sign out</a>'),header('<a class="login-signin" aria-label="Account">Sign in</a>'),header('<a aria-label="Account Home">Sign in</a>'),`<main>${fallbackIn}</main>`,`<header hidden>${fallbackIn}</header>`])
  await fixture(html,async window=>{registered(window);assert.deepEqual(await ihgAccountPage(ihgHomeURL,'inspect'),{state:'pending',stage:'ihg-site-session-unverified'},html);});
 // The class must be stable around the SDK read: fallback and strict Sign In do not mix.
 for(const [before,after] of [[fallbackOut,signedOut],[signedOut,fallbackOut],[fallbackOut,signedIn],[fallbackOut,'<main>Shell</main>'],['<main>Shell</main>',fallbackOut]] as const)await fixture(before,async window=>{
  registered(window,()=>{window.document.body.innerHTML=after;});
  assert.deepEqual(await ihgAccountPage(ihgHomeURL,'inspect'),{state:'pending',stage:'ihg-controls-changed'},before+' -> '+after);
 });
 await fixture(fallbackOut,async window=>{registered(window,()=>{window.document.body.innerHTML=header(fallbackIn+nativeOut);});assert.deepEqual(await ihgAccountPage(ihgHomeURL,'inspect'),{state:'pending',stage:'ihg-signin-signout-conflict'});});
 // Explicit unregistered behaviour is unchanged by the fallback.
 await fixture(fallbackOut,async window=>{window.gigya={accounts:{getAccountInfo:({callback}:any)=>callback({errorCode:0,UID:'PRIVATE_UID',isRegistered:false})}};assert.deepEqual(await ihgAccountPage(ihgHomeURL,'inspect'),{state:'signed-out',stage:'ihg-sdk-unregistered'});});
});
test('login opens the rendered fallback anchor once (strict first) and keeps every guard',async()=>{
 await fixture('<main><a id="body">Sign In</a></main>'+header('<a id="entry" class="logIn-link logIn-block login-signin" role="button" aria-label="Account Home"><span>Sign in</span><span hidden>PRIVATE Jane</span></a>'),async window=>{
  const clicks:string[]=[];window.document.addEventListener('click',(event:any)=>{event.preventDefault();clicks.push(event.target.closest('a')?.id);});
  window.gigya={get accounts(){return assert.fail('Login entry cannot read SDK');}};
  assert.deepEqual(await ihgAccountPage(ihgHomeURL,'login'),{state:'login-opened'});assert.deepEqual(clicks,['entry']);
 });
 await fixture(header('<a id="fallback" class="login-signin" aria-label="Account Home">Sign in</a><a id="strict" class="login-signin">Sign In</a>'),async window=>{
  const clicks:string[]=[];window.document.addEventListener('click',(event:any)=>{event.preventDefault();clicks.push(event.target.id);});
  assert.deepEqual(await ihgAccountPage(ihgHomeURL,'login'),{state:'login-opened'});assert.deepEqual(clicks,['strict'],'the strict anchor is preferred');
 });
 for(const html of [header('<form><a class="login-signin" aria-label="Account Home">Sign in</a></form>'),header('<a class="login-signin" aria-label="Account Home" target="_blank">Sign in</a>'),
  header('<a class="login-signin" aria-label="Account Home" aria-disabled="true">Sign in</a>'),header('<a class="login-signin" aria-label="Account Home"><span>Sign in</span><span>PRIVATE Jane</span></a>'),`<main>${fallbackIn}</main>`])
  await fixture(html,async window=>{window.document.addEventListener('click',()=>assert.fail('Unsafe or unrelated fallback must not be activated'));assert.deepEqual(await ihgAccountPage(ihgHomeURL,'login'),{state:'site-changed',stage:'ihg-login-control-unavailable'},html);});
 await fixture(header(fallbackIn+nativeOut),async window=>{window.document.addEventListener('click',()=>assert.fail('A visible sign-out is an existing session'));assert.deepEqual(await ihgAccountPage(ihgHomeURL,'login'),{state:'login-ready'});});
});
test('the activation header recognizes the same rendered fallback and nothing broader',async()=>{
 for(const [html,signIn] of [[fallbackOut,true],[signedOut,true],[header('<a class="login-signin" aria-label="Account Home"><span>Sign in</span><span>PRIVATE Jane</span></a>'),false],[header('<a class="login-signin" aria-label="Account">Sign in</a>'),false],[`<main>${fallbackIn}</main>`,false]] as const)
  await fixture(html,async()=>{const read=ihgActivationHeader(ihgHomeURL);assert.equal(read.state,'read');if(read.state==='read')assert.equal(read.signIn,signIn,html);assert.doesNotMatch(JSON.stringify(read),/PRIVATE|Jane/);});
});
test('the SDK-only identity is valid only on its own signed-out stage and only for inspect',()=>{
 const inactive={state:'signed-out',stage:'ihg-sdk-site-inactive',identity:'synthetic-opaque-uid'};
 assert.equal(validIhgAccountPageResult(inactive,'inspect'),true);assert.equal(ihgSiteInactiveIdentity(inactive),'synthetic-opaque-uid');
 for(const value of [{state:'signed-out',stage:'ihg-sdk-site-inactive'},{...inactive,identity:''},{...inactive,identity:'x'.repeat(257)},{...inactive,extra:1},{state:'signed-out',stage:'ihg-sdk-unregistered',identity:'synthetic'},{state:'pending',stage:'ihg-sdk-site-inactive'}])
  assert.equal(validIhgAccountPageResult(value,'inspect'),false,JSON.stringify(value));
 assert.equal(validIhgAccountPageResult(inactive,'login'),false);
 assert.equal(validIhgAccountPageResult({state:'pending',stage:'ihg-site-session-unverified'},'inspect'),true);
 assert.equal(ihgSiteInactiveIdentity({state:'signed-out',stage:'ihg-sdk-unregistered'}),undefined);assert.equal(ihgSiteInactiveIdentity({state:'authenticated',identity:'x'} as never),undefined);
});

test('implicit or unregistered Gigya identities never authenticate; only explicit false is signed-out',async()=>{
 // Only an explicit `isRegistered:false` is negative evidence.
 await fixture('<main>Welcome back</main>',async window=>{
  window.gigya={accounts:{getAccountInfo:({callback}:any)=>callback({errorCode:0,UID:'PRIVATE_UID',isRegistered:false})}};
  const result=await ihgAccountPage(ihgHomeURL,'inspect');assert.deepEqual(result,{state:'signed-out',stage:'ihg-sdk-unregistered'});assert.equal(JSON.stringify(result).includes('PRIVATE'),false);
 });
 // A missing or malformed flag is unknown: never signed-out, never authenticated.
 for(const response of [{errorCode:0,UID:'PRIVATE_UID'},{errorCode:0,UID:'PRIVATE_UID',isRegistered:null},{errorCode:0,UID:'PRIVATE_UID',isRegistered:'true'},{errorCode:0,UID:'PRIVATE_UID',isRegistered:1}])
  await fixture('<main>Welcome back</main>',async window=>{
   window.gigya={accounts:{getAccountInfo:({callback}:any)=>callback(response)}};
   const result=await ihgAccountPage(ihgHomeURL,'inspect');assert.deepEqual(result,{state:'site-changed',stage:'member-identity-invalid'},JSON.stringify(response));assert.equal(JSON.stringify(result).includes('PRIVATE'),false);
  });
 // Explicit false beside the native sign-out, before or after the read, is contradictory.
 await fixture(signedIn,async window=>{
  window.gigya={accounts:{getAccountInfo:({callback}:any)=>callback({errorCode:0,UID:'PRIVATE_UID',isRegistered:false})}};
  assert.deepEqual(await ihgAccountPage(ihgHomeURL,'inspect'),{state:'pending',stage:'ihg-signin-signout-conflict'});
 });
 await fixture('<main>Welcome back</main>',async window=>{
  window.gigya={accounts:{getAccountInfo({callback}:any){queueMicrotask(()=>{window.document.body.innerHTML=signedIn;callback({errorCode:0,UID:'PRIVATE_UID',isRegistered:false});});}}};
  assert.deepEqual(await ihgAccountPage(ihgHomeURL,'inspect'),{state:'pending',stage:'ihg-signin-signout-conflict'});
 });
 // A page-wide sign-out that is not the native header control is no contradiction.
 await fixture('<main><button>Sign out</button></main>',async window=>{
  window.gigya={accounts:{getAccountInfo:({callback}:any)=>callback({errorCode:0,UID:'PRIVATE_UID',isRegistered:false})}};
  assert.deepEqual(await ihgAccountPage(ihgHomeURL,'inspect'),{state:'signed-out',stage:'ihg-sdk-unregistered'});
 });
});

test('Gigya anonymous response is signed out only with the corroborating stable native Sign In',async()=>{
 await fixture(signedOut,async window=>{
  window.gigya={accounts:{getAccountInfo:({callback}:any)=>callback({errorCode:403005,errorMessage:'PRIVATE'})}};
  const result=await ihgAccountPage(ihgHomeURL,'inspect');assert.deepEqual(result,{state:'signed-out',stage:'ihg-sdk-unauthorized'});assert.equal(JSON.stringify(result).includes('PRIVATE'),false);
 });
 for(const html of ['<main>Anonymous shell</main>',signedIn,both,'<a>Sign In / Join for free</a>'])await fixture(html,async window=>{
  window.gigya={accounts:{getAccountInfo:({callback}:any)=>callback({errorCode:403005})}};
  assert.deepEqual(await ihgAccountPage(ihgHomeURL,'inspect'),{state:'site-changed',stage:'member-identity-invalid'},html);
 });
 await fixture(signedOut,async window=>{
  window.gigya={accounts:{getAccountInfo({callback}:any){queueMicrotask(()=>{window.document.body.innerHTML='<input type="password">';callback({errorCode:403005});});}}};
  assert.deepEqual(await ihgAccountPage(ihgHomeURL,'inspect'),{state:'pending',stage:'ihg-controls-changed'});
 });
});

test('wrong origin or changed full href and visible challenges refuse both SDK reads and sign-in activation',async()=>{
 for(const [html,url,stage] of [
  [signedOut,'https://other.example/','origin-mismatch'],
  [signedOut,ihgHomeURL+'?changed=1','origin-mismatch'],
  ['<h1>Access Denied</h1>'+signedIn,ihgHomeURL,undefined],
  ['<iframe title="captcha"></iframe>'+signedOut,ihgHomeURL,'ihg-human-verification'],
  ['<input autocomplete="one-time-code">'+signedIn,ihgHomeURL,'ihg-human-verification'],
 ] as const)await fixture(html,async window=>{
  let clicks=0;window.document.addEventListener('click',()=>clicks++);
  Object.defineProperty(window,'gigya',{get(){assert.fail('Denied page must not read SDK');}});
  for(const operation of ['inspect','login'] as const)assert.deepEqual(await ihgAccountPage(ihgHomeURL,operation),stage?{state:stage==='ihg-human-verification'?'access-denied':'site-changed',stage}:{state:'access-denied'});
  assert.equal(clicks,0);
 },url);
});

test('the asynchronous identity result cannot survive changed controls, SDK, document URL or challenge',async()=>{
 for(const change of ['controls','sdk','href','challenge'] as const)await fixture(signedIn,async window=>{
  const accounts={getAccountInfo({callback}:any){queueMicrotask(()=>{
   if(change==='controls')window.document.body.innerHTML='<input type="password">';
   if(change==='sdk')window.gigya={accounts:{}};
   if(change==='href')window.history.replaceState(null,'',ihgHomeURL+'?changed=1');
   if(change==='challenge')window.document.body.innerHTML='<h1>Verification required</h1>'+signedIn;
   callback({errorCode:0,UID:'PRIVATE_UID',isRegistered:true});
  });}};window.gigya={accounts};
  const result=await ihgAccountPage(ihgHomeURL,'inspect');
  assert.deepEqual(result,change==='controls'?{state:'pending',stage:'ihg-controls-changed'}:change==='sdk'?{state:'pending',stage:'sdk-changed'}:change==='href'?{state:'site-changed',stage:'origin-mismatch'}:{state:'access-denied',stage:'ihg-human-verification'});
  assert.equal(JSON.stringify(result).includes('PRIVATE'),false);
 });
});

test('SDK errors, malformed identities and bounded callback timeout expose only fixed failures',async t=>{
 for(const response of [null,{}, {errorCode:1,UID:'PRIVATE',isRegistered:true}, {errorCode:0,UID:'',isRegistered:true}, {errorCode:0,UID:123,isRegistered:true}, {errorCode:0,UID:'x'.repeat(257),isRegistered:true}])await fixture(signedIn,async window=>{
  window.gigya={accounts:{getAccountInfo:({callback}:any)=>callback(response)}};
  assert.deepEqual(await ihgAccountPage(ihgHomeURL,'inspect'),{state:'site-changed',stage:'member-identity-invalid'});
 });
 await fixture(signedIn,async window=>{
  window.gigya={accounts:{getAccountInfo:()=>{throw Error('PRIVATE');}}};
  assert.deepEqual(await ihgAccountPage(ihgHomeURL,'inspect'),{state:'site-changed',stage:'member-identity-invalid'});
  window.gigya={accounts:{getAccountInfo:()=>{}}};
  const original=setTimeout;t.mock.method(globalThis,'setTimeout',((fn:any,ms:number,...args:any[])=>original(fn,ms===10000?1:ms,...args)) as any);
  assert.deepEqual(await ihgAccountPage(ihgHomeURL,'inspect'),{state:'network-error',stage:'ihg-identity-timeout'});
 });
});

test('login activates only the native header Sign In once and never touches form submission or password values',async()=>{
 // An unrelated Sign In earlier in document order (and one in a form) is never clicked.
 await fixture('<main><a id="body">Sign In</a><form><button id="form">Sign in</button></form></main>'+header('<a id="entry" class="logIn-link login-signin" role="button" aria-haspopup="dialog">Sign In</a>'),async window=>{
  const clicks:string[]=[];window.document.addEventListener('click',(event:any)=>{event.preventDefault();clicks.push(event.target.id);});
  window.gigya={get accounts(){return assert.fail('Login entry cannot read SDK');}};
  assert.deepEqual(await ihgAccountPage(ihgHomeURL,'login'),{state:'login-opened'});assert.deepEqual(clicks,['entry']);
 });
 for(const html of ['<a>Sign In</a>','<form><button>Sign in</button></form>',header('<a>Sign In</a>'),header('<button class="login-signin">Sign In</button>'),`<main>${nativeIn}</main>`,`<header hidden>${nativeIn}</header>`,
  header('<form><a class="login-signin">Sign In</a></form>'),header('<form id="login"></form><a class="login-signin" form="login">Sign In</a>'),header('<a class="login-signin" target="_blank">Sign In</a>'),
  header('<a class="login-signin" disabled>Sign In</a>'),header('<a class="login-signin" aria-disabled="true">Sign In</a>')])await fixture(html,async window=>{
  window.document.addEventListener('click',()=>assert.fail('Unsafe or unrelated sign-in control must not be activated'));
  assert.deepEqual(await ihgAccountPage(ihgHomeURL,'login'),{state:'site-changed',stage:'ihg-login-control-unavailable'},html);
 });
 for(const html of ['<input type="password" value="PRIVATE">'+signedOut,signedIn])await fixture(html,async window=>{
  window.document.addEventListener('click',()=>assert.fail('An existing form or session must not be clicked'));
  assert.deepEqual(await ihgAccountPage(ihgHomeURL,'login'),{state:'login-ready'});
 });
});

test('document guards and exact result validation cannot admit untrusted extra fields',async()=>{
 await fixture('',async window=>{
  assert.equal(ihgAccountDocument(ihgHomeURL+'?changed=1'),'untrusted');
  assert.ok(['ready','loading'].includes(ihgAccountDocument(ihgHomeURL)));
  assert.equal(validIhgAccountPageResult({state:'authenticated',identity:'synthetic'},'login'),false);
  for(const value of [{state:['pending'],stage:'sdk-missing'},{state:'pending',stage:['sdk-missing']},{state:'authenticated',identity:'synthetic',profile:'PRIVATE'},{state:'login-opened',identity:'PRIVATE'}])assert.equal(validIhgAccountPageResult(value,'inspect'),false);
  // A signed-out answer must name one fixed reason, and only on inspect.
  for(const stage of ['ihg-password-visible','ihg-sdk-unregistered','ihg-sdk-unauthorized'])assert.equal(validIhgAccountPageResult({state:'signed-out',stage},'inspect'),true);
  for(const value of [{state:'signed-out'},{state:'signed-out',stage:'PRIVATE'},{state:'signed-out',stage:'ihg-signed-out-unconfirmed'},{state:'pending',stage:'ihg-password-visible'}])assert.equal(validIhgAccountPageResult(value,'inspect'),false,JSON.stringify(value));
  assert.equal(validIhgAccountPageResult({state:'signed-out',stage:'ihg-password-visible'},'login'),false);
 });
});

test('activation header evidence agrees with the native login behavior across visible and hidden controls',async()=>{
 const cases=[
  {html:header('<a class="login-signin"> Sign \n In </a>'),field:'signIn',state:'login-opened',clicks:1},
  {html:header(`<nav hidden>${nativeOut}</nav>`+nativeIn)+'<main><a>Sign Out</a></main>',field:'signIn',state:'login-opened',clicks:1},
  {html:header('<a class="login-signout" aria-label="Log out">Account</a>'),field:'signOut',state:'login-ready',clicks:0},
  {html:'<input type="password" value="PRIVATE">',field:'password',state:'login-ready',clicks:0},
  {html:'<h2>Verify your identity</h2>'+signedOut,field:'challenge',state:'access-denied',clicks:0},
  {html:'<h1>Access Denied</h1>'+signedOut,field:'refusal',state:'access-denied',clicks:0},
 ] as const;
 for(const item of cases)await fixture(item.html,async window=>{
  let clicks=0;window.document.addEventListener('click',()=>clicks++);
  const read=ihgActivationHeader(ihgHomeURL);
  assert.equal(read.state,'read');if(read.state!=='read')assert.fail('Missing header evidence');
  assert.equal(read[item.field],true);
  if(item.html.includes('hidden'))assert.equal(read.signOut,false,'hidden or page-wide sign-out is not header evidence');
  assert.doesNotMatch(JSON.stringify(read),/PRIVATE/);
  assert.equal((await ihgAccountPage(ihgHomeURL,'login')).state,item.state);
  assert.equal(clicks,item.clicks);
 });
 // Neither reader counts an empty aria-label, a page-wide Sign In or an unhooked header link.
 for(const html of [header('<a class="login-signin" aria-label="">Sign in</a>'),'<a>Sign In</a>',header('<a>Sign In</a>')])await fixture(html,async()=>{
  const read=ihgActivationHeader(ihgHomeURL);assert.equal(read.state,'read');
  if(read.state==='read')assert.equal(read.signIn,false,html);
  assert.deepEqual(await ihgAccountPage(ihgHomeURL,'login'),{state:'site-changed',stage:'ihg-login-control-unavailable'},html);
 });
});
