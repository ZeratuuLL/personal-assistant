// Real Firefox, disposable local website/profile only. This does not prove airline access.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import {installFirefox,readFirefoxConnection,ensureFirefox,systemProcessRuntime} from '../src/firefox-runtime.js';
import {requestFirefoxQuit} from '../src/firefox-quit.js';
const enabled=process.env.FLIGHT_FIREFOX_LIFECYCLE_TEST==='1';
const delay=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function until(check:()=>boolean,label:string){const end=Date.now()+45000;while(!check()){if(Date.now()>end)throw Error(label);await delay(100);}}
test('real Firefox preserves container session through headed/headless/headed normal tool lifecycle',{skip:!enabled},async t=>{
 const firefox=process.env.FLIGHT_TEST_FIREFOX,webext=process.env.FLIGHT_TEST_WEBEXT;
 assert.ok(firefox&&webext,'explicit disposable-fixture browser and web-ext paths required');
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'pa-firefox-session-'))),bundle=path.join(root,'bundle'),profile=path.join(root,'profile');
 fs.chmodSync(root,0o700);fs.mkdirSync(bundle,{mode:0o700});
 let phase='before',done=false;let handle:{pid:number}|undefined;
 const observations:{phase:string;session:boolean;persistent:boolean}[]=[],containers:string[]=[];
 let extensionError:string|undefined;
 const server=http.createServer((req,res)=>{
  const u=new URL(req.url??'/','http://127.0.0.1');res.setHeader('Cache-Control','no-store');
  if(u.pathname==='/control'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({phase,seen:observations.some(o=>o.phase===phase)}));return;}
  if(u.pathname==='/set'){res.writeHead(302,{'Set-Cookie':['fixture_session=dummy; HttpOnly; Path=/; SameSite=Lax','fixture_persistent=dummy; HttpOnly; Path=/; SameSite=Lax; Max-Age=3600'],Location:'/read?phase=before'});res.end();return;}
  if(u.pathname==='/read'){const cookies=(req.headers.cookie??'').split(';').map(s=>s.trim());observations.push({phase:u.searchParams.get('phase')??'',session:cookies.includes('fixture_session=dummy'),persistent:cookies.includes('fixture_persistent=dummy')});res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Local session fixture</title>Local synthetic session');return;}
  if(u.pathname==='/done'){let body='';req.on('data',b=>body+=b);req.on('end',()=>{const value=JSON.parse(body);if(value.error)extensionError=value.error;else containers.push(value.container);done=true;res.end('ok');});return;}
  res.writeHead(404);res.end();
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+(server.address() as net.AddressInfo).port;
 const lease=net.createServer();
 t.after(async()=>{
  let cleanupError:unknown;
  try{
   const rows=systemProcessRuntime.list();
   const browser=rows.find(r=>r.command.startsWith(firefox+' ')&&(r.command.includes(' -profile '+profile+' ')||r.command.endsWith(' -profile '+profile)));
   const launcher=rows.find(r=>r.pid===handle?.pid&&r.command.includes('--firefox-profile '+profile));
   const known=rows.filter(r=>r.pid===browser?.pid||r.ppid===browser?.pid);
   if(browser){
    const port=Number(browser.command.match(/-start-debugger-server (\d+)/)?.[1]);
    await requestFirefoxQuit({port,pid:browser.pid,profile,timeoutMs:15000});
    await until(()=>!systemProcessRuntime.list().some(r=>known.some(k=>k.pid===r.pid&&k.command===r.command)),'fixture browser did not finish normal Quit');
   }
   if(launcher&&systemProcessRuntime.list().some(r=>r.pid===launcher.pid&&r.command===launcher.command)){systemProcessRuntime.kill(launcher.pid,'SIGINT');await until(()=>!systemProcessRuntime.list().some(r=>r.pid===launcher.pid&&r.command===launcher.command),'fixture launcher did not exit');}
  }catch(error){cleanupError=error;}
  if(lease.listening)await new Promise<void>(resolve=>lease.close(()=>resolve()));server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
  // Never delete a profile which may still be in use after failed cleanup.
  if(!cleanupError)fs.rmSync(root,{recursive:true,force:true});
  if(cleanupError)throw cleanupError;
 });
 fs.writeFileSync(path.join(bundle,'manifest.json'),JSON.stringify({manifest_version:2,name:'Disposable session test',version:'1.0',permissions:['tabs','contextualIdentities','cookies','http://127.0.0.1/*']}));
 fs.writeFileSync(path.join(bundle,'worker.js'),`(async()=>{const base=${JSON.stringify(base)};try{const {phase}=await(await fetch(base+'/control')).json();const all=await browser.contextualIdentities.query({});const c=all.find(c=>c.name==='Fixture session')??await browser.contextualIdentities.create({name:'Fixture session',color:'blue',icon:'circle'});const tab=await browser.tabs.create({url:base+(phase==='before'?'/set':'/read?phase='+encodeURIComponent(phase)),cookieStoreId:c.cookieStoreId,active:false});while(!(await(await fetch(base+'/control')).json()).seen)await new Promise(r=>setTimeout(r,100));while((await browser.tabs.get(tab.id)).status!=='complete')await new Promise(r=>setTimeout(r,100));await browser.tabs.remove(tab.id);await fetch(base+'/done',{method:'POST',body:JSON.stringify({container:c.cookieStoreId})});}catch(e){await fetch(base+'/done',{method:'POST',body:JSON.stringify({error:String(e)})});}})();`);
 await installFirefox(root,bundle);
 fs.writeFileSync(path.join(root,'runtime.json'),JSON.stringify({firefox,webext}),{mode:0o600});
 await new Promise<void>((resolve,reject)=>{lease.once('error',reject);lease.listen(readFirefoxConnection(root).port,'127.0.0.1',resolve);});
 for(const [nextPhase,mode] of [['before','headed'],['after','headless'],['again','headed']] as const){
  phase=nextPhase;done=false;const started=Date.now();handle=await ensureFirefox(root,mode);
  await until(()=>done,'fixture extension did not finish');assert.equal(extensionError,undefined);
  assert.deepEqual(observations.find(o=>o.phase===phase),{phase,session:true,persistent:true});
  assert.equal(fs.existsSync(path.join(root,'runtime.shutdown.json')),false,'no unresolved shutdown before returning');
  t.diagnostic(mode+' phase '+phase+': '+(Date.now()-started)+'ms, both cookies present');
 }
 assert.equal(containers.length,3);assert.equal(new Set(containers).size,1,'same container across restarts');
});
