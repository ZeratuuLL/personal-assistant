// E2 session-only-cookie persistence across a CLEAN Firefox restart, synthetic
// localhost only (no credentials). E1 default lost session cookies; Mozilla notes
// Session Restore (browser.startup.page=3) may retain logins. We compare, in the
// SAME container across two launches per variant:
//   A: default startup (no restore), source tab closed before quit
//   B: startup.page=3 (restore), source tab LEFT OPEN at quit
//   C: startup.page=3 (restore), source tab closed before quit
// Persistent cookie + localStorage are controls (must survive). The session cookie
// (Set-Cookie with no Max-Age) is the question. Clean shutdown via SIGINT to
// web-ext (E1 observed graceful). Uses installed E1 Firefox + pinned web-ext.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';

const FF = process.env.FLIGHT_FIREFOX_BIN ||
  fileURLToPath(new URL('../experiments/.scratch/Firefox.app/Contents/MacOS/firefox',import.meta.url));
const WEBEXT = process.env.FLIGHT_WEB_EXT_BIN || 'web-ext';
const V = 'SREST';
const collected = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- synthetic fixture ----
const page = `<pre id="result">pending</pre><script>
const q=new URLSearchParams(location.search);
if(q.get('op')==='set') localStorage.setItem('ls', q.get('v')||'');
const ck=n=>{const m=document.cookie.match(new RegExp('(?:^|; )'+n+'=([^;]*)'));return m?m[1]:'none'};
document.getElementById('result').textContent=JSON.stringify({persist:ck('iso_persist'),session:ck('iso_session'),ls:localStorage.getItem('ls')||'none'});
</script>`;
function startFixture() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/page') {
      const extra = {};
      if (u.searchParams.get('op') === 'set') {
        const v = (u.searchParams.get('v') || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 16);
        extra['set-cookie'] = [`iso_persist=${v}; Max-Age=86400; Path=/`, `iso_session=${v}; Path=/`];
      }
      res.writeHead(200, {'content-type': 'text/html', ...extra}); res.end(page); return;
    }
    if (u.pathname === '/report') { let b = ''; req.on('data', c => b += c); req.on('end', () => { try { collected.push(JSON.parse(b)); } catch {} res.end('ok'); }); return; }
    res.writeHead(404); res.end();
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({server, port: server.address().port})));
}

function stageExtension(dir, port, variant) {
  fs.mkdirSync(dir, {recursive: true});
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    manifest_version: 2, name: 'sess-probe', version: '1.0',
    permissions: ['contextualIdentities', 'cookies', 'tabs', 'http://127.0.0.1/*'],
    background: {scripts: ['config.js', 'bg.js']},
    browser_specific_settings: {gecko: {id: 'sess-probe@pa.invalid'}},
  }));
  fs.writeFileSync(path.join(dir, 'config.js'), `const PORT=${port};const VARIANT=${JSON.stringify(variant)};\n`);
  fs.writeFileSync(path.join(dir, 'bg.js'), `
const BASE='http://127.0.0.1:'+PORT;
const report=o=>fetch(BASE+'/report',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(o)}).catch(()=>{});
async function openRead(csid,pathq){
  const tab=await browser.tabs.create({url:BASE+pathq,cookieStoreId:csid,active:false});
  const dl=Date.now()+15000;
  while(Date.now()<dl){try{const[t]=await browser.tabs.executeScript(tab.id,{code:"(document.getElementById('result')||{}).textContent||'pending'"});if(t&&t!=='pending')return{tab,data:JSON.parse(t)};}catch(e){}await new Promise(r=>setTimeout(r,250));}
  return{tab,data:{error:'timeout'}};
}
(async()=>{try{
  let ex=await browser.contextualIdentities.query({});
  for(let i=0;i<10&&!ex.find(c=>c.name==='sess');i++){await new Promise(r=>setTimeout(r,400));ex=await browser.contextualIdentities.query({});}
  const found=ex.find(c=>c.name==='sess');
  await report({op:'seen',variant:VARIANT,launch:found?'restart':'fresh',count:ex.length,names:ex.map(c=>c.name).slice(0,8)});
  if(!found){
    const c=await browser.contextualIdentities.create({name:'sess',color:'blue',icon:'circle'});
    const {tab,data}=await openRead(c.cookieStoreId,'/page?op=set&v=${V}');
    await report({phase:'write',variant:VARIANT,...data});
    if(VARIANT!=='B')await browser.tabs.remove(tab.id).catch(()=>{});
    await new Promise(r=>setTimeout(r,3000)); // flush container + cookies before clean quit
    await report({op:'sentinel',phase:'write-done',variant:VARIANT});
  }else{
    const {tab,data}=await openRead(found.cookieStoreId,'/page?op=check');
    await report({phase:'check',variant:VARIANT,...data});
    await browser.tabs.remove(tab.id).catch(()=>{});
    await report({op:'sentinel',phase:'check-done',variant:VARIANT});
  }
}catch(e){await report({op:'fatal',error:String(e&&e.message)});}})();
`);
}

function launch(profile, ext, startupPage) {
  const args = ['run', '--source-dir', ext, '--firefox', FF, '--firefox-profile', profile,
    '--keep-profile-changes', '--profile-create-if-missing', '--no-input', '--no-reload', '--arg=-headless',
    '--pref', 'privacy.userContext.enabled=true', '--pref', 'browser.startup.page=' + startupPage,
    '--pref', 'browser.sessionstore.resume_from_crash=false'];
  return spawn(WEBEXT, args, {stdio: 'ignore'});
}
async function runOnce(profile, ext, startupPage, sentinelPhase, name) {
  const child = launch(profile, ext, startupPage);
  let info = {};
  const closed = new Promise((r) => child.once('close', (code, signal) => { info = {code, signal}; r(); }));
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline && !collected.some(c => c.op === 'sentinel' && c.phase === sentinelPhase && c.variant === name)) await sleep(500);
  await sleep(2000); // extra settle so container/cookies flush before a CLEAN quit
  child.kill('SIGINT'); // clean quit
  let forcedKill = false;
  const kill = setTimeout(() => { forcedKill = true; try { child.kill('SIGKILL'); } catch {} }, 8000);
  await closed; clearTimeout(kill);
  await sleep(1500);
  // A forced kill is NOT a clean restart; such evidence must be discarded.
  return {forcedKill, closeSignal: info.signal ?? null, closeCode: info.code ?? null};
}

async function variant(name, startupPage) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `sess-${name}-`));
  const profile = path.join(root, 'profile'); fs.mkdirSync(profile);
  const ext = path.join(root, 'ext');
  const {server, port} = await startFixture();
  try {
    stageExtension(ext, port, name);
    const t0 = Date.now();
    const w = await runOnce(profile, ext, startupPage, 'write-done', name); // launch 1: write
    const r = await runOnce(profile, ext, startupPage, 'check-done', name); // launch 2: clean restart, check
    const check = collected.find(c => c.phase === 'check' && c.variant === name) || {};
    const forcedKill = w.forcedKill || r.forcedKill;
    return {variant: name, startupPage, sourceTabOpenAtQuit: name === 'B',
      persist: check.persist ?? 'no-check', localStorage: check.ls ?? 'no-check',
      // Session-cookie evidence is only valid under a genuinely CLEAN quit.
      session: forcedKill ? 'INVALID-forced-kill' : (check.session ?? 'no-check'),
      cleanQuit: !forcedKill, quitSignals: [w.closeSignal, r.closeSignal],
      seconds: +((Date.now() - t0) / 1000).toFixed(1)};
  } finally { await new Promise((r) => server.close(() => r())); fs.rmSync(root, {recursive: true, force: true}); }
}

// Only the CLEAN variants are run. B is intentionally omitted: with startup.page=3
// its restored source tab is /page?op=set, which RE-SETS the cookie on restart, so
// it cannot prove genuine session-restore persistence.
const results = [];
results.push(await variant('A', 1)); // default startup, no restore, owned tab closed
results.push(await variant('C', 3)); // Session Restore, owned tab closed (clean signal)
console.log(JSON.stringify({expected: {persist: 'SREST', localStorage: 'SREST'},
  note: 'session=SREST under cleanQuit=true means the session-only cookie survived a genuine clean restart; B omitted (restored op=set tab would re-set)',
  results}, null, 2));
console.log('DEBUG seen:', JSON.stringify(collected.filter(c => c.op === 'seen')));
