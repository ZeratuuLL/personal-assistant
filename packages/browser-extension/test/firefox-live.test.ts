import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

// A real, credential-free Firefox test. All pages and values are synthetic and
// local; this is a browser compatibility check, not airline/login acceptance.
test('real Firefox container API preserves MAIN world and document targeting',{skip:process.env.FLIGHT_FIREFOX_TEST!=='1',timeout:90000},async()=>{
 const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..');
 const binary=process.env.FLIGHT_FIREFOX_BINARY??path.join(root,'experiments/.scratch/Firefox.app/Contents/MacOS/firefox');
 const webExt=process.env.FLIGHT_FIREFOX_WEB_EXT??path.join(root,'experiments/node_modules/.bin/web-ext');
 assert.ok(fs.existsSync(binary),'Firefox test binary required');assert.ok(fs.existsSync(webExt),'web-ext test executable required');
 const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'pa-firefox-api-'));fs.chmodSync(scratch,0o700);
 let resolveResult!:(result:Record<string,unknown>)=>void;
 const result=new Promise<Record<string,unknown>>(resolve=>{resolveResult=resolve;});
 const server=http.createServer((req,res)=>{
  if(req.method==='POST'&&req.url==='/result'){
   let body='';req.on('data',chunk=>{body+=chunk;if(body.length>8192)req.destroy();});req.on('end',()=>{try{resolveResult(JSON.parse(body));res.end('ok');}catch{res.writeHead(400);res.end();}});return;
  }
  res.setHeader('Content-Type','text/html');res.end('<!doctype html><body>Fixture<script>window.fixtureMain="page-value";</script></body>');
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+(server.address() as {port:number}).port;
 const ext=path.join(scratch,'extension');fs.mkdirSync(ext);
 const adapter=JSON.stringify(path.join(root,'packages/browser-extension/src/firefox-tabs.ts'));
 const account=JSON.stringify(path.join(root,'packages/browser-extension/src/account-tabs.ts'));
 const code=`import {firefoxAccountApi,backgroundFirefox} from ${adapter};import {AccountTab} from ${account};
 const origin=${JSON.stringify(origin)};const out={};
 (async()=>{try{
 await backgroundFirefox(browser);
 const a=await firefoxAccountApi(browser,'united','fixture_a'),b=await firefoxAccountApi(browser,'united','fixture_b');
 const win=(await browser.windows.getAll({windowTypes:['normal']}))[0];
 const ta=await a.tabs.create({windowId:win.id,url:origin,active:false}),tb=await b.tabs.create({windowId:win.id,url:origin,active:false});
 async function ready(api,tab,oldId){for(let i=0;i<100;i++){try{const r=await api.scripting.executeScript({target:{tabId:tab.id},injectImmediately:true,world:'ISOLATED',func:()=>document.readyState,args:[]});if(r[0]?.documentId!==oldId&&['complete','interactive'].includes(r[0]?.result))return r[0].documentId;}catch{}await new Promise(r=>setTimeout(r,100));}throw Error('fixture-not-ready');}
 const da=await ready(a,ta),db=await ready(b,tb);out.documentIds=typeof da==='string'&&typeof db==='string'&&da!==db;
 const run=(api,tab,id,world,func,args=[])=>api.scripting.executeScript({target:{tabId:tab.id,documentIds:[id]},injectImmediately:true,world,func,args});
 const main=await run(a,ta,da,'MAIN',()=>window.fixtureMain);out.main=main[0]?.result==='page-value';
 await run(a,ta,da,'ISOLATED',()=>{localStorage.setItem('synthetic','A');document.cookie='synthetic=A; path=/';return true;});
 const br=await run(b,tb,db,'ISOLATED',()=>({local:localStorage.getItem('synthetic'),cookie:document.cookie}));out.isolation=br[0]?.result.local===null&&!br[0]?.result.cookie.includes('synthetic=A');
 await a.tabs.update(ta.id,{url:origin+'/next'});const da2=await ready(a,ta,da);out.newDocument=da2!==da;
 let rejected=false;try{const r=await run(a,ta,da,'ISOLATED',()=>{document.body.dataset.wrong='yes';return true;});rejected=r.length===0;}catch{rejected=true;}out.staleRejected=rejected;
 const after=await run(a,ta,da2,'ISOLATED',()=>({wrong:document.body.dataset.wrong,local:localStorage.getItem('synthetic')}));out.noWrongDocumentAction=!after[0]?.result.wrong;out.sessionRetained=after[0]?.result.local==='A';
 const delta=await firefoxAccountApi(browser,'delta','fixture_navigation');
 delta.permissions={contains:options=>browser.permissions.contains({...options,origins:['http://127.0.0.1/*']})};
 const accountTab=await AccountTab.open(delta,'delta',new AbortController().signal);const original=accountTab.currentDocument();
 await accountTab.openLogin();const path=await accountTab.run('ISOLATED',()=>location.pathname);
 out.accountNavigation=accountTab.currentDocument()!==original&&path==='/skymiles/login';await accountTab.close();
 out.background=(await browser.windows.get(win.id)).state==='minimized';
 await a.tabs.remove(ta.id);await b.tabs.remove(tb.id);
 }catch(error){out.failed=true;out.reason=String(error.reason??error.message);}await fetch(origin+'/result',{method:'POST',body:JSON.stringify(out)});})();`;
 await build({stdin:{contents:code,resolveDir:root},outfile:path.join(ext,'worker.js'),bundle:true,platform:'browser',format:'iife',target:'firefox155',logLevel:'silent',plugins:[{name:'local-account-fixture',setup(builder){builder.onLoad({filter:/account-tabs\.ts$/},async({path:file})=>({contents:fs.readFileSync(file,'utf8').replaceAll('https://www.delta.com',origin).replaceAll('https://signin.delta.com',origin),loader:'ts'}));}}]});
 fs.writeFileSync(path.join(ext,'manifest.json'),JSON.stringify({manifest_version:2,name:'Personal Assistant synthetic API test',version:'1.0',browser_specific_settings:{gecko:{id:'pa-api-test@local.invalid',strict_min_version:'155.0'}},permissions:['scripting','contextualIdentities','cookies','tabs','http://127.0.0.1/*'],background:{scripts:['worker.js']}}));
 const log=fs.openSync(path.join(scratch,'browser.log'),'wx',0o600);
 const child=spawn(webExt,['run','--source-dir',ext,'--firefox',binary,'--firefox-profile',path.join(scratch,'profile'),'--profile-create-if-missing','--keep-profile-changes','--no-input','--no-reload','--arg=-headless','--pref','privacy.userContext.enabled=true'],{stdio:['ignore',log,log]});
 const ended=new Promise<void>(resolve=>child.once('close',()=>resolve()));let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  const values=await Promise.race([result,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('Firefox fixture timeout; '+scratch)),70000);}),ended.then(()=>{throw Error('Firefox exited before fixture result; '+scratch);})]);
  console.log('Firefox API fixture:',JSON.stringify(values));
  for(const key of ['documentIds','main','isolation','newDocument','staleRejected','noWrongDocumentAction','sessionRetained','accountNavigation'])assert.equal(values[key],true,key);
  assert.equal(values.failed,undefined);
 }finally{
  clearTimeout(timer);child.kill('SIGINT');const kill=setTimeout(()=>child.kill('SIGKILL'),4000);await ended;clearTimeout(kill);fs.closeSync(log);server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
 }
});
