import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium,type BrowserContext,type Page} from 'playwright-core';
import {recoverManagedAccount} from '../../credential-worker/src/account-recovery.js';
import {recoverySources} from '../../credential-worker/src/recovery.js';
import type {RecoveryEvent} from '../../credential-worker/src/outcome.js';
import {readAlaskaIdentity} from '../src/providers/alaska-identity.js';
import {accountMatches,readAccountBinding,newAccountCandidate,establishAccountBinding} from '../src/account-binding.js';
import {ProfileStore} from '../src/profile.js';
import {withBrowser} from '../src/browser.js';
import {chromeExecutable} from '../src/config.js';
import {createSearchService} from '../src/core.js';
import {adapterFor,type SourceAdapter} from '../src/providers/registry.js';
import {main} from '../src/cli.js';
import {IdentityRequiredError,SignedOutError,FlightError} from '../src/errors.js';

// All airline requests are fulfilled locally, with synthetic identities/passwords.
// Exercises the real signed-worker logic and browser persistence; no Keychain claim.
test('background CLI account A/B/A, bootstrap proof, mismatch replacement and rejected cross-account credentials',
  {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:180_000},async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'account-recovery-browser-'));const store=new ProfileStore(root);
  for(const profile of ['a','b']){store.create('alaska',profile);fs.writeFileSync(path.join(store.require('alaska',profile),'legacy-sentinel'),'preserved');}
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  let submissions=0;let recoveryCalls=0;
  const credentials:Record<string,string>={a:'synthetic-A',b:'synthetic-B'};
  const route=async(context:BrowserContext)=>{
    await context.route('**/*',async r=>{
      const req=r.request();const u=new URL(req.url());
      if(u.origin!=='https://www.alaskaair.com'){await r.abort();return;}
      const identity=(await req.allHeaders()).cookie?.match(/fixture_account=(synthetic-[AB])/)?.[1]??null;
      if(u.pathname==='/account/submit'){
        const fields=new URLSearchParams(req.postData()??'');submissions++;
        const selected=fields.get('username');
        if(!['synthetic-A','synthetic-B'].includes(selected??'')||fields.get('password')!=='synthetic-secret'){await r.fulfill({status:401,body:'Rejected'});return;}
        await r.fulfill({status:200,contentType:'text/html',headers:{'set-cookie':'fixture_account='+selected+'; Max-Age=600; HttpOnly; Secure; Path=/'},body:'<button>Sign out</button>'});return;
      }
      if(u.pathname==='/search/__data.json'){
        await r.fulfill({contentType:'application/json',body:JSON.stringify({nodes:[{data:identity?[{user:1},{personId:2},identity]:[{user:1},null]}]})});return;
      }
      await r.fulfill({contentType:'text/html',body:identity?'<button>Sign out</button>':
        '<button>Sign in</button><form method="post" action="/account/submit"><label>Username<input name="username" autocomplete="username"></label><label>Password<input name="password" type="password" autocomplete="current-password"></label><button type="submit">Sign in</button></form>'});
    });
  };
  const browser=<T>(profile:string,work:(page:Page)=>Promise<T>)=>withBrowser('alaska',profile,true,async page=>{await route(page.context());return work(page);},store);
  const verify=async(page:Page,profile:string)=>{
    const expected=readAccountBinding(store.require('alaska',profile),'alaska',profile);
    if(!expected)throw new IdentityRequiredError();
    await page.goto('https://www.alaskaair.com/search/');
    const identity=await readAlaskaIdentity(page);if(identity===null)throw new SignedOutError();
    if(!accountMatches(expected,identity))throw new IdentityRequiredError();
    return identity;
  };
  const adapter:SourceAdapter={...adapterFor('alaska'),login:async(profile,options)=>{
    recoveryCalls++;const events:RecoveryEvent[]=[];
    const result=await store.withLock('alaska',profile,dir=>recoverManagedAccount(dir,'alaska',profile,
      {username:credentials[profile]!,password:'synthetic-secret'}, {
        config:recoverySources.alaska,inspectIdentity:readAlaskaIdentity,cancelled:()=>false,onEvent:event=>events.push(event),
        launch:async directory=>{
          const context=await chromium.launchPersistentContext(directory,{executablePath:chromeExecutable,headless:true,chromiumSandbox:true,
            ignoreDefaultArgs:['--password-store=basic','--use-mock-keychain','about:blank'],args:['--restore-last-session']});
          await route(context);return context;
        },
      }));
    options?.onRecoveryEvidence?.(events);
    if(result!=='authenticated')throw new FlightError(events.includes('account-mismatch')?'IDENTITY_MISMATCH':'RECOVERY_FAILED');
    await browser(profile,page=>verify(page,profile));
  },search:async query=>{
    if(!readAccountBinding(store.require('alaska',query.profile),'alaska',query.profile))throw new IdentityRequiredError();
    return browser(query.profile,async page=>{
      const identity=await verify(page,query.profile);
      return {query,searchedAt:new Date().toISOString(),coverage:'initial-results',warnings:[],outbound:[{
        segments:[{marketingAirline:'Alaska',flightNumber:'AS FIXTURE',origin:'SEA',destination:'SFO',departure:query.depart+'T17:30:00-07:00',arrival:query.depart+'T19:30:00-07:00'}],stops:0,duration:'2h',
        fares:[{product:'Main',available:true,cash:identity==='synthetic-A'?111:222,currency:'USD',priceBasis:'per-person',priceScope:'one-way'}],
      }]};
    });
  }};
  const search=createSearchService(store,()=>adapter);const logs:string[]=[];const errors:string[]=[];
  const log=console.log;const error=console.error;console.log=value=>logs.push(String(value));console.error=value=>errors.push(String(value));
  t.after(()=>{console.log=log;console.error=error;});
  const run=(profile:string)=>main(['search','--source','alaska','--profile',profile,'--origin','SEA','--destination','SFO','--depart','2099-09-21','--refresh'],search);
  for(const [profile,price] of [['a',111],['b',222],['a',111]] as const){
    logs.length=0;assert.equal(await run(profile),0,errors.join('\n'));assert.match(logs.join('\n'),new RegExp(String(price)));
  }
  assert.equal(submissions,2);assert.equal(recoveryCalls,2);
  const old=readAccountBinding(store.require('alaska','a'),'alaska','a')!;
  // Synthetic fixture mutation: emulate a stale/wrong saved account session.
  await browser('a',async page=>{await page.context().addCookies([{name:'fixture_account',value:'synthetic-B',domain:'www.alaskaair.com',path:'/',secure:true,httpOnly:true,expires:Date.now()/1000+600}]);});
  assert.equal(await run('a'),0,errors.join('\n'));assert.equal(submissions,3);assert.equal(recoveryCalls,3);
  const renewed=readAccountBinding(store.require('alaska','a'),'alaska','a')!;
  assert.notEqual(renewed.browserSubdir,old.browserSubdir);assert.equal(accountMatches(renewed,'synthetic-A'),true);
  assert.equal(fs.existsSync(path.join(store.require('alaska','a'),old.browserSubdir)),true);
  // Changed credentials resolve to B while alias A remains bound to A.
  credentials.a='synthetic-B';await browser('a',async page=>{await page.context().clearCookies();});
  logs.length=0;assert.equal(await run('a'),38);assert.equal(submissions,4);assert.equal(recoveryCalls,4);
  assert.equal(logs.length,0);assert.deepEqual(readAccountBinding(store.require('alaska','a'),'alaska','a'),renewed);
  assert.doesNotMatch(errors.join('\n'),/synthetic-secret|synthetic-[AB]/);
  for(const profile of ['a','b'])assert.equal(fs.readFileSync(path.join(store.require('alaska',profile),'legacy-sentinel'),'utf8'),'preserved');
});


test('managed pre-password verification relaunches the same candidate once and preserves binding guards',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:120_000},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'account-human-browser-'));const store=new ProfileStore(root);
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const mode of ['complete','cancel','no-password','post-password','silent','mismatch'] as const){
  store.create('alaska',mode);const directory=store.require('alaska',mode);
  const expected=mode==='mismatch'?establishAccountBinding(directory,'alaska',mode,newAccountCandidate(directory),'expected-account',{passwordSubmitted:true,browserClosed:true}):undefined;
  const launches:{directory:string;visible:boolean}[]=[];let current:BrowserContext|undefined;
  let submissions=0,notices=0;const events:RecoveryEvent[]=[];
  const form='<form method="post" action="/account/submit"><input name="username" autocomplete="username"><input name="password" type="password" autocomplete="current-password"><button type="submit">Sign in</button></form>';
  const result=await recoverManagedAccount(directory,'alaska',mode,{username:'fixture-user',password:'fixture-secret'},{
   config:recoverySources.alaska,inspectIdentity:async()=> 'fixture-account',cancelled:()=>false,onEvent:e=>events.push(e),
   onVerificationReady:()=>{
    notices++;const page=current!.pages().at(-1)!;
    if(mode==='cancel'){void page.close();return;}
    // Only the synthetic challenge is cleared. The actual worker fills/submits.
    void page.evaluate(noPassword=>{document.querySelector('#capInput')?.remove();if(noPassword)document.body.innerHTML='<button>Sign out</button>';},mode==='no-password'||mode==='mismatch');
   },
   launch:async(browserDirectory,visible=false)=>{
    launches.push({directory:browserDirectory,visible});
    current=await chromium.launchPersistentContext(browserDirectory,{executablePath:process.env.FLIGHT_TEST_CHROME??chromeExecutable,headless:true,chromiumSandbox:true});
    await current.route('**/*',async route=>{
     const url=new URL(route.request().url());if(url.origin!=='https://www.alaskaair.com'){await route.abort();return;}
     if(url.pathname==='/account/submit'){
      submissions++;await route.fulfill({contentType:'text/html',body:mode==='post-password'?'<input id="capInput">':'<button>Sign out</button>'});return;
     }
     await route.fulfill({contentType:'text/html',body:mode==='silent'?'<button>Sign out</button>':(mode==='post-password'?'':'<input id="capInput">')+form});
    });return current;
   },
  });
  assert.equal(launches[0]?.visible,false);
  assert.equal(submissions,mode==='complete'||mode==='post-password'?1:0);
  if(mode==='post-password'||mode==='silent'){
   assert.equal(result,mode==='silent'?'failed':'verification-required');assert.equal(launches.length,1);assert.equal(notices,0);
  }else{
   assert.equal(launches.length,2);assert.equal(launches[1]!.visible,true);
   assert.equal(launches[0]!.directory,launches[1]!.directory);assert.equal(notices,1);
   assert.equal(result,mode==='complete'||mode==='no-password'?'authenticated':'failed');
  }
  const binding=readAccountBinding(directory,'alaska',mode);
  assert.equal(Boolean(binding),mode==='complete'||mode==='no-password'||mode==='mismatch');
  if(mode==='mismatch'){assert.deepEqual(binding,expected);assert.ok(events.includes('account-mismatch'));}
  else if(binding)assert.equal(accountMatches(binding,'fixture-account'),true);
  assert.equal(events.includes('manual-login-completed'),mode==='no-password');
  assert.equal(events.filter(e=>e==='password-submitted').length,submissions);
 }
});
