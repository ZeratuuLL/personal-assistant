import test from 'node:test';
import {fixtureAccount} from './account-fixture.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {createSearchService} from '../src/core.js';
import {main} from '../src/cli.js';
import {withBrowser,navigate} from '../src/browser.js';
import {ProfileStore} from '../src/profile.js';
import {airlineSession,verifyAirlineSession} from '../src/providers/airline-session.js';
import {adapterFor,type SourceAdapter} from '../src/providers/registry.js';
import {recoverCredentials} from '../src/credential-accessor.js';

// Local HTTP/browser fixture, not live airline or native Keychain acceptance.
test('one CLI search crosses signed-out browser, automatic helper recovery and reopened live fetch',
  {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:120_000},async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'search-recovery-browser-'));
  const store=new ProfileStore(root);store.create('alaska','fixture');fixtureAccount(store);
  let passwordSubmissions=0;const helperCalls:string[]=[];const launchModes:boolean[]=[];
  const server=http.createServer((req,res)=>{
    if(req.url==='/authenticate' && req.method==='POST'){
      let body='';req.on('data',data=>body+=data);req.on('end',()=>{
        if(body==='username=fixture&password=synthetic'){
          passwordSubmissions++;res.writeHead(303,{'Set-Cookie':'fixture_session=present; Max-Age=600; HttpOnly; Path=/','Location':'/search'});res.end();
        }else{res.writeHead(401);res.end('Fixture credentials rejected');}
      });return;
    }
    res.writeHead(200,{'Content-Type':'text/html'});
    if(req.headers.cookie?.includes('fixture_session=present'))res.end('<button>Sign out</button><p id="fare">123</p>');
    else res.end('<button>Sign in</button><form action="/authenticate" method="POST"><label>Username<input name="username"></label><label>Password<input name="password" type="password"></label><button>Submit</button></form>');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const browser:typeof withBrowser=async(source,profile,headless,work)=>{
    launchModes.push(headless);assert.equal(headless,true);
    return withBrowser(source,profile,headless,async page=>{
      await page.route('**/*',route=>route.request().url().startsWith(origin+'/')?route.continue():route.abort());
      return work(page);
    },store);
  };
  const config={source:'alaska' as const,origin,checkUrl:origin+'/search',loginUrl:origin+'/login'};
  const session=airlineSession({...config,recover:(profile,options)=>recoverCredentials('alaska',profile,{allowEnrollment:options.allowEnrollment},async operation=>{
    helperCalls.push(operation);assert.equal(operation,'recover');
    // The fixture stands in for the native helper. Only synthetic credentials
    // enter this local form; the production keychain and real profiles are untouched.
    await browser('alaska',profile,true,async page=>{
      await navigate(page,config.loginUrl);
      await page.getByLabel('Username',{exact:true}).fill('fixture');
      await page.getByLabel('Password',{exact:true}).fill('synthetic');
      await page.getByRole('button',{name:'Submit',exact:true}).click();
      await page.getByRole('button',{name:'Sign out',exact:true}).waitFor();
    });
    return 'authenticated';
  })},store,browser);
  const adapter:SourceAdapter={...adapterFor('alaska'),...session,search:async query=>browser('alaska',query.profile,true,async page=>{
    await navigate(page,config.checkUrl);await verifyAirlineSession(page,config);
    const cash=Number(await page.locator('#fare').textContent());
    return {query,searchedAt:new Date().toISOString(),coverage:'initial-results',warnings:[],outbound:[{
      segments:[{marketingAirline:'Alaska',flightNumber:'AS FIXTURE',origin:'SEA',destination:'SFO',departure:query.depart+'T17:30:00-07:00',arrival:query.depart+'T19:30:00-07:00'}],duration:'2h',stops:0,
      fares:[{product:'Main',available:true,cash,currency:'USD',priceBasis:'per-person',priceScope:'one-way'}],
    }]};
  })};
  const logs:string[]=[];const errors:string[]=[];const log=console.log;const error=console.error;
  console.log=(value:unknown)=>logs.push(String(value));console.error=(value:unknown)=>errors.push(String(value));
  try{
    const exit=await main(['search','--source','alaska','--profile','fixture','--origin','SEA','--destination','SFO','--depart','2099-09-15','--refresh'],createSearchService(store,()=>adapter));
    assert.equal(exit,0,errors.join('\n'));assert.match(logs.join('\n'),/AS FIXTURE/);assert.match(logs.join('\n'),/123/);
    assert.equal(passwordSubmissions,1);assert.deepEqual(helperCalls,['recover']);assert.ok(launchModes.every(Boolean));
    assert.equal(launchModes.length,5,'Initial search, login preflight, recovery, reopened check, resumed search');
    assert.equal(errors.length,0);
  } finally {
    console.log=log;console.error=error;
    server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
    fs.rmSync(root,{recursive:true,force:true});
  }
});
