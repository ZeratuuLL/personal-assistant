import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {randomBytes} from 'node:crypto';
import {createCollector} from './collector.mjs';
const [source,profile,...extra]=process.argv.slice(2);
if(source!=='delta'||!profile||!/^[a-z0-9_-]{1,32}$/.test(profile)||extra.length){console.error('Usage: node scripts/browser-probe/start.mjs delta PROFILE');process.exit(2);}
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'flight-extension-probe-'));fs.chmodSync(directory,0o700);
const extension=path.join(directory,'extension');fs.mkdirSync(extension,{mode:0o700});
const rejections=[];
const token=randomBytes(32).toString('hex');const collector=await createCollector(token,category=>{
 rejections.push(category);
 console.error('Collector rejected a request: '+category+'. Airline access is still unverified.');
 fs.writeFileSync(path.join(directory,'collector-log.json'),JSON.stringify({rejections})+'\n',{mode:0o600});
});
const write=(name,text)=>fs.writeFileSync(path.join(extension,name),text,{mode:0o600,flag:'wx'});
write('manifest.json',JSON.stringify({manifest_version:3,name:'Delta Background Diagnostic',version:'0.1.0',description:'One bounded public-resource test; does not establish authentication.',
  host_permissions:['https://www.delta.com/*','http://127.0.0.1/*'],background:{service_worker:'worker.mjs',type:'module'},action:{default_title:'Delta diagnostic: no authentication claim'},
  content_security_policy:{extension_pages:"script-src 'self'; object-src 'self'; connect-src https://www.delta.com http://127.0.0.1:*"}},null,2));
write('probe.mjs',fs.readFileSync(new URL('./probe.mjs',import.meta.url),'utf8'));
write('config.mjs',`export const collector=${JSON.stringify(`http://127.0.0.1:${collector.port}/result`)};\nexport const token=${JSON.stringify(token)};\n`);
write('worker.mjs',`import {runProbe} from './probe.mjs';\nimport {collector,token} from './config.mjs';\nchrome.runtime.onInstalled.addListener(()=>{void(async()=>{\n await chrome.action.setBadgeText({text:'RUN'});\n const results=await runProbe(fetch,Date.now,()=>chrome.action.setBadgeText({text:'RUN'}));\n try {const response=await fetch(collector,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(results),credentials:'omit',redirect:'error',signal:AbortSignal.timeout(10000)});\n await chrome.action.setBadgeText({text:response.ok?'DONE':'ERR'});\n }catch{await chrome.action.setBadgeText({text:'ERR'});}\n})();});\n`);
fs.writeFileSync(path.join(directory,'instructions.txt'),`Development diagnostic for ${source}/${profile}.\nUse the ordinary Chrome profile intended for this test. This does not read the harness profile.\nOpen chrome://extensions, enable Developer mode, Load unpacked, select:\n${extension}\nIt makes two fixed Delta GETs in the background and posts safe status-only results to this local collector. It reads no response bodies, passwords or cookie values and opens no tabs. Chrome grants access to www.delta.com and local 127.0.0.1.\nKeep the agent process running. No command entry is needed. Remove the extension after the test.\nA restarted collector needs its newly printed extension folder; do not reload an old folder.\n`,{mode:0o600});
console.log(`Prepared ${source} background diagnostic for profile label '${profile}'.`);
console.log('Extension folder: '+extension);console.log('Setup instructions: '+path.join(directory,'instructions.txt'));
console.log('Waiting for Chrome extension installation; no browser opened. Authentication not established.');
let timedOut=false;
const timer=setTimeout(()=>{timedOut=true;void collector.close();},30*60*1000);
const cancel=()=>{void collector.close();};process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
try {
 const results=await collector.result;
 if(!results){console.log(timedOut?'Installation wait expired.':'Diagnostic cancelled.');process.exitCode=1;}
 else {
  for(const r of results)console.log(`${r.label}: ${r.outcome}, HTTP ${r.status}, ${r.type}, redirect ${r.redirected}, ${r.durationMs} ms`);
  console.log('Authentication not established. These are network results only.');
  const resultPath=path.join(directory,'result.json');fs.writeFileSync(resultPath,JSON.stringify({source,profile,authentication:'not-established',results})+'\n',{mode:0o600});console.log('Result: '+resultPath);
 }
}finally{clearTimeout(timer);process.off('SIGINT',cancel);process.off('SIGTERM',cancel);await collector.close();}
