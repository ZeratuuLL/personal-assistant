// C2r1 managed-runtime lifecycle tests for ensureFirefox(root, mode, signal, proc).
// The OS process table is injected (no real Firefox/web-ext/airline/profile access);
// a temp root is built with installFirefox so readState/binaries validate normally.
// The fake models browser Quit separately from launcher SIGINT and final session writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ensureFirefox, installFirefox, invalidateFirefoxRuntime, updateFirefoxExtension, systemProcessRuntime, type ProcessRuntime, type FirefoxRuntimeMode} from '../src/firefox-runtime.js';

function writePrivate(file: string, data: string): void { fs.writeFileSync(file, data, {mode: 0o600}); fs.chmodSync(file, 0o600); }
function writeLock(root: string, obj: unknown): void { writePrivate(path.join(root, 'runtime.lock'), JSON.stringify(obj) + '\n'); }
function readLock(root: string): {pid: number; startedAt: number; mode?: string} { return JSON.parse(fs.readFileSync(path.join(root, 'runtime.lock'), 'utf8')); }

async function setupRoot(t: {after(fn: () => void): void}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-rt-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const bundle = path.join(root, 'bundle'); fs.mkdirSync(bundle);
  fs.writeFileSync(path.join(bundle, 'worker.js'), '// worker\n');
  fs.writeFileSync(path.join(bundle, 'manifest.json'), JSON.stringify({manifest_version: 2, name: 'x', version: '1.0'}));
  await installFirefox(root, bundle);
  const firefox = path.join(root, 'firefox-bin'); fs.writeFileSync(firefox, '#!/bin/sh\n');
  const webext = path.join(root, 'webext-bin'); fs.writeFileSync(webext, '#!/bin/sh\n');
  writePrivate(path.join(root, 'runtime.json'), JSON.stringify({firefox, webext}));
  return {root, firefox, webext, webextReal: fs.realpathSync(webext), profile: path.join(root, 'profile')};
}

const launcherCmd = (webextReal: string, firefox: string, profile: string, mode: FirefoxRuntimeMode, extra = '') =>
  `node ${webextReal} run --firefox ${firefox} --firefox-profile ${profile}${extra}${mode === 'headless' ? ' --arg=-headless' : ''}`;
const firefoxCmd = (firefox: string, profile: string, mode: FirefoxRuntimeMode) =>
  `${firefox} -foreground -start-debugger-server 6000 -profile ${profile}${mode === 'headless' ? ' -headless' : ''}`;

interface FakeOpts { noFlush?:boolean; lostAck?:boolean; kill?: 'exit' | 'ignore'; listThrows?: boolean; forward?: Record<number, number>; onSleep?: (procs: Map<number, string>) => void; }
function makeProc(initial: {pid: number; command: string}[], opts: FakeOpts = {}) {
  const procs = new Map(initial.map(p => [p.pid, p.command] as const));
  const launches: {command: string; args: string[]; env: NodeJS.ProcessEnv; pid: number}[] = [];
  const killed: number[] = [], quits:number[]=[];
  let checkpoint={modifiedMs:1,complete:false,sessionFile:false};
  let clock = 1000, nextPid = 9000;
  const proc: ProcessRuntime = {
    now: () => clock,
    checkpoint:()=>({...checkpoint}),
    async quit(input){input.beforeQuit();quits.push(input.pid);if(opts.kill!=='ignore'){procs.delete(input.pid);if(!opts.noFlush)checkpoint={modifiedMs:++clock,complete:true,sessionFile:true};}return {acknowledged:!opts.lostAck};},
    list() { if (opts.listThrows) throw new Error('ps failed'); return [...procs].map(([pid, command]) => ({pid, command})); },
    kill(pid) {
      killed.push(pid);
      if ((opts.kill ?? 'exit') === 'ignore') return;
      procs.delete(pid);
      const forwarded = opts.forward?.[pid]; if (forwarded !== undefined) procs.delete(forwarded); // web-ext stops Firefox
    },
    launch(command, args, env) {
      const pid=nextPid;nextPid+=2;launches.push({command,args,env,pid});
      procs.set(pid,[command,...args].join(' '));
      const firefox=args[args.indexOf('--firefox')+1]!,profile=args[args.indexOf('--firefox-profile')+1]!;
      procs.set(pid+1,firefoxCmd(firefox,profile,args.includes('--arg=-headless')?'headless':'headed'));
      return pid;
    },
    sleep(ms, signal) {
      if (signal?.aborted) return Promise.reject(new Error('aborted'));
      opts.onSleep?.(procs);
      clock += ms;
      if (signal?.aborted) return Promise.reject(new Error('aborted'));
      return Promise.resolve();
    },
  };
  return {proc, procs, launches, killed, quits};
}
const code = (e: unknown) => (e as {code?: string}).code;

test('reuses a live launcher+child when recorded and actual mode both match', async t => {
  const {root, firefox, webextReal, profile} = await setupRoot(t);
  writeLock(root, {pid: 100, startedAt: 1, mode: 'headless'});
  const f = makeProc([
    {pid: 100, command: launcherCmd(webextReal, firefox, profile, 'headless')},
    {pid: 101, command: firefoxCmd(firefox, profile, 'headless')},
  ]);
  const r = await ensureFirefox(root, 'headless', undefined, f.proc);
  assert.equal(r.pid, 100);
  assert.equal(f.launches.length, 0);
  assert.equal(f.killed.length, 0);
  assert.equal(readLock(root).pid, 100);
});

test('a launch race: waits for the Firefox child to appear, then reuses', async t => {
  const {root, firefox, webextReal, profile} = await setupRoot(t);
  writeLock(root, {pid: 100, startedAt: 1, mode: 'headless'});
  const f = makeProc([{pid: 100, command: launcherCmd(webextReal, firefox, profile, 'headless')}],
    {onSleep: procs => procs.set(101, firefoxCmd(firefox, profile, 'headless'))});
  const r = await ensureFirefox(root, 'headless', undefined, f.proc);
  assert.equal(r.pid, 100);
  assert.equal(f.launches.length, 0, 'reused, not relaunched');
  assert.equal(f.killed.length, 0, 'launcher preserved');
});

test('a launcher with no child within the bound fails connection-required and preserves it', async t => {
  const {root, firefox, webextReal, profile} = await setupRoot(t);
  writeLock(root, {pid: 100, startedAt: 1, mode: 'headless'});
  const f = makeProc([{pid: 100, command: launcherCmd(webextReal, firefox, profile, 'headless')}]);
  await assert.rejects(ensureFirefox(root, 'headless', undefined, f.proc), e => code(e) === 'BROWSER_CONNECTION_REQUIRED');
  assert.equal(f.launches.length, 0);
  assert.equal(f.killed.length, 0, 'live launcher left for retry');
});

test('mode mismatch quits the browser before stopping its childless launcher and relaunching', async t => {
  const {root, firefox, webextReal, profile} = await setupRoot(t);
  writeLock(root, {pid: 100, startedAt: 1, mode: 'headless'});
  const f = makeProc([
    {pid: 100, command: launcherCmd(webextReal, firefox, profile, 'headless')},
    {pid: 101, command: firefoxCmd(firefox, profile, 'headless')},
  ], {forward: {100: 101}});
  const r = await ensureFirefox(root, 'headed', undefined, f.proc);
  assert.deepEqual(f.killed, [100], 'SIGINT only after browser normal Quit');
  assert.ok(!f.procs.has(100) && !f.procs.has(101), 'both exited');
  assert.equal(f.launches.length, 1);
  assert.ok(!f.launches[0]!.args.includes('--arg=-headless'));
  assert.equal(readLock(root).mode, 'headed');
  assert.equal(readLock(root).pid, r.pid);
});

test('an orphaned Firefox receives normal Quit and a fresh launch without a signal', async t => {
  const {root, firefox, profile} = await setupRoot(t);
  writeLock(root, {pid: 100, startedAt: 1, mode: 'headless'});
  const f = makeProc([{pid: 101, command: firefoxCmd(firefox, profile, 'headless')}]);
  const r = await ensureFirefox(root, 'headless', undefined, f.proc);
  assert.deepEqual(f.quits,[101]);
  assert.deepEqual(f.killed, []);
  assert.equal(f.launches.length, 1);
  assert.ok(f.launches[0]!.args.includes('--arg=-headless'));
  assert.equal(readLock(root).pid, r.pid);
});

test('a legacy runtime.lock without a valid mode forces a graceful verified restart', async t => {
  const {root, firefox, webextReal, profile} = await setupRoot(t);
  writeLock(root, {pid: 100, startedAt: 1}); // no mode
  const f = makeProc([
    {pid: 100, command: launcherCmd(webextReal, firefox, profile, 'headed')},
    {pid: 101, command: firefoxCmd(firefox, profile, 'headed')},
  ], {forward: {100: 101}});
  await ensureFirefox(root, 'headed', undefined, f.proc);
  assert.deepEqual(f.killed, [100]);
  assert.equal(f.launches.length, 1);
  assert.equal(readLock(root).mode, 'headed');
});

test('an unsafe runtime.lock (wrong permissions) fails closed, never restarts', async t => {
  const {root} = await setupRoot(t);
  writeLock(root, {pid: 100, startedAt: 1, mode: 'headless'});
  fs.chmodSync(path.join(root, 'runtime.lock'), 0o644); // group/other readable -> unsafe
  const f = makeProc([]);
  await assert.rejects(ensureFirefox(root, 'headless', undefined, f.proc), e => code(e) === 'BRIDGE_STATE_INVALID');
  assert.equal(f.launches.length, 0);
});

test('ownership matches whole-argument boundaries: a profile-prefix sibling is not touched', async t => {
  const {root, firefox, webextReal, profile} = await setupRoot(t);
  const f = makeProc([{pid: 100, command: launcherCmd(webextReal, firefox, `${profile}-sibling`, 'headless')}]);
  const r = await ensureFirefox(root, 'headless', undefined, f.proc);
  assert.equal(f.killed.length, 0, 'sibling profile not signalled');
  assert.equal(f.launches.length, 1, 'fresh launch for our profile');
  assert.equal(r.pid, f.launches[0]!.pid);
});

test('a duplicate launcher for our profile is ambiguous and fails busy', async t => {
  const {root, firefox, webextReal, profile} = await setupRoot(t);
  const f = makeProc([
    {pid: 100, command: launcherCmd(webextReal, firefox, profile, 'headless')},
    {pid: 102, command: launcherCmd(webextReal, firefox, profile, 'headless')},
  ]);
  await assert.rejects(ensureFirefox(root, 'headless', undefined, f.proc), e => code(e) === 'PROFILE_BUSY');
  assert.equal(f.launches.length, 0);
});

test('an unexpected non-browser process holding our profile fails busy', async t => {
  const {root, profile} = await setupRoot(t);
  const f = makeProc([{pid: 300, command: `tail -f ${profile}`}]);
  await assert.rejects(ensureFirefox(root, 'headless', undefined, f.proc), e => code(e) === 'PROFILE_BUSY');
  assert.equal(f.launches.length, 0);
});

test('unrelated processes are never signalled and do not block a fresh launch', async t => {
  const {root} = await setupRoot(t);
  writeLock(root, {pid: 200, startedAt: 1, mode: 'headless'}); // recorded pid reused by a foreign process
  const f = makeProc([{pid: 200, command: '/Applications/Firefox.app/Contents/MacOS/firefox -P someone-else'}]);
  const r = await ensureFirefox(root, 'headless', undefined, f.proc);
  assert.equal(f.killed.length, 0);
  assert.equal(f.launches.length, 1);
  assert.equal(r.pid, f.launches[0]!.pid);
});

test('mode detection matches flag boundaries, not a "-headless" substring inside a path/arg', async t => {
  const {root, firefox, webextReal, profile} = await setupRoot(t);
  writeLock(root, {pid: 100, startedAt: 1, mode: 'headed'});
  const f = makeProc([
    {pid: 100, command: launcherCmd(webextReal, firefox, profile, 'headed', ' --user-agent Mozilla-headless-test')},
    {pid: 101, command: firefoxCmd(firefox, profile, 'headed')},
  ]);
  const r = await ensureFirefox(root, 'headed', undefined, f.proc);
  assert.equal(r.pid, 100, 'the misleading substring did not flip the mode');
  assert.equal(f.launches.length, 0);
});

test('a fresh launch records mode, passes -headless only when headless, and strips MOZ_HEADLESS', async t => {
  const prior = process.env.MOZ_HEADLESS;
  process.env.MOZ_HEADLESS = '1';
  t.after(() => { if (prior === undefined) delete process.env.MOZ_HEADLESS; else process.env.MOZ_HEADLESS = prior; });
  const headed = await setupRoot(t);
  const a = makeProc([]);
  const ra = await ensureFirefox(headed.root, 'headed', undefined, a.proc);
  assert.equal(a.launches[0]!.command, process.execPath);
  assert.equal(a.launches[0]!.args[0], headed.webextReal);
  assert.ok(!a.launches[0]!.args.includes('--arg=-headless'));
  assert.equal(a.launches[0]!.env.MOZ_HEADLESS, undefined, 'inherited MOZ_HEADLESS must not force a headed flow invisible');
  assert.equal(readLock(headed.root).mode, 'headed');
  assert.equal(ra.pid, a.launches[0]!.pid);

  const headless = await setupRoot(t);
  const b = makeProc([]);
  await ensureFirefox(headless.root, 'headless', undefined, b.proc);
  assert.ok(b.launches[0]!.args.includes('--arg=-headless'));
  assert.equal(b.launches[0]!.env.MOZ_HEADLESS, undefined);
  assert.equal(readLock(headless.root).mode, 'headless');
});

test('an unobservable process table fails closed (connection-required), never double-launches', async t => {
  const {root} = await setupRoot(t);
  const f = makeProc([], {listThrows: true});
  await assert.rejects(ensureFirefox(root, 'headless', undefined, f.proc), e => code(e) === 'BROWSER_CONNECTION_REQUIRED');
  assert.equal(f.launches.length, 0);
});

test('a browser that will not exit fails connection-required after one normal Quit, no force or relaunch', async t => {
  const {root, firefox, webextReal, profile} = await setupRoot(t);
  writeLock(root, {pid: 100, startedAt: 1, mode: 'headless'});
  const f = makeProc([
    {pid: 100, command: launcherCmd(webextReal, firefox, profile, 'headless')},
    {pid: 101, command: firefoxCmd(firefox, profile, 'headless')},
  ], {kill: 'ignore'});
  await assert.rejects(ensureFirefox(root, 'headed', undefined, f.proc), e => code(e) === 'BROWSER_CONNECTION_REQUIRED');
  assert.deepEqual(f.quits,[101]);assert.deepEqual(f.killed, [], 'no signal to a live browser or its launcher');
  assert.equal(f.launches.length, 0);
});

test('a pre-aborted signal cancels (CANCELLED) before any process action', async t => {
  const {root} = await setupRoot(t);
  const ac = new AbortController(); ac.abort();
  const f = makeProc([]);
  await assert.rejects(ensureFirefox(root, 'headless', ac.signal, f.proc), e => code(e) === 'CANCELLED');
  assert.equal(f.launches.length, 0);
  assert.equal(f.killed.length, 0);
});

test('cancellation during a graceful shutdown wait surfaces CANCELLED, no relaunch', async t => {
  const {root, firefox, webextReal, profile} = await setupRoot(t);
  writeLock(root, {pid: 100, startedAt: 1, mode: 'headless'});
  const ac = new AbortController();
  const f = makeProc([
    {pid: 100, command: launcherCmd(webextReal, firefox, profile, 'headless')},
    {pid: 101, command: firefoxCmd(firefox, profile, 'headless')},
  ], {kill: 'ignore', onSleep: () => ac.abort()});
  await assert.rejects(ensureFirefox(root, 'headed', ac.signal, f.proc), e => code(e) === 'CANCELLED');
  assert.equal(f.launches.length, 0);
});

test('unacknowledged cleanup forces a verified restart even for the same mode',async t=>{
 const {root,firefox,webextReal,profile}=await setupRoot(t);
 writeLock(root,{pid:100,startedAt:1,mode:'headless'});
 const f=makeProc([{pid:100,command:launcherCmd(webextReal,firefox,profile,'headless')},{pid:101,command:firefoxCmd(firefox,profile,'headless')}],{forward:{100:101}});
 invalidateFirefoxRuntime(root);assert.equal(readLock(root).mode,undefined);
 await ensureFirefox(root,'headless',undefined,f.proc);assert.deepEqual(f.killed,[100]);assert.equal(f.launches.length,1);
});
test('a new launcher also must produce a verified Firefox child before returning',async t=>{
 const {root}=await setupRoot(t),f=makeProc([]);
 f.proc.launch=(cmd,args)=>{f.procs.set(9000,[cmd,...args].join(' '));return 9000;};
 await assert.rejects(ensureFirefox(root,'headless',undefined,f.proc),{code:'BROWSER_CONNECTION_REQUIRED'});
 assert.equal(f.killed.length,0);assert.equal(readLock(root).pid,9000);
});
test('a command merely mentioning both paths is not an owned launcher',async t=>{
 const {root,webextReal,profile}=await setupRoot(t);
 const f=makeProc([{pid:100,command:`cat ${webextReal} ${profile}`}]);
 await assert.rejects(ensureFirefox(root,'headless',undefined,f.proc),{code:'PROFILE_BUSY'});assert.equal(f.killed.length,0);
});

const helperCommand=(firefox:string,profile:string,parent=101)=>path.join(path.dirname(firefox),'plugin-container.app/Contents/MacOS/plugin-container')+' -parentPid '+parent+' -profile '+profile+' 3 tab';
for(const mode of ['headless','headed'] as const)test('normal Firefox content helpers permit '+mode+' reuse',async t=>{
 const {root,firefox,webextReal,profile}=await setupRoot(t);writeLock(root,{pid:100,mode});
 const f=makeProc([{pid:100,command:launcherCmd(webextReal,firefox,profile,mode)},{pid:101,command:firefoxCmd(firefox,profile,mode)},{pid:102,command:helperCommand(firefox,profile)}]);
 const list=f.proc.list;f.proc.list=()=>list().map(p=>({...p,ppid:p.pid===102?101:1}));
 assert.equal((await ensureFirefox(root,mode,undefined,f.proc)).pid,100);assert.equal(f.killed.length,0);assert.equal(f.launches.length,0);
});
test('mode change waits for verified helpers after main browser exits without signalling them',async t=>{
 const {root,firefox,webextReal,profile}=await setupRoot(t);writeLock(root,{pid:100,mode:'headed'});let waited=false;
 const f=makeProc([{pid:100,command:launcherCmd(webextReal,firefox,profile,'headed')},{pid:101,command:firefoxCmd(firefox,profile,'headed')},{pid:102,command:helperCommand(firefox,profile)}],{forward:{100:101},onSleep:procs=>{waited=true;procs.delete(102);}});
 const list=f.proc.list;f.proc.list=()=>list().map(p=>({...p,ppid:p.pid===102&&f.procs.has(101)?101:1}));
 await ensureFirefox(root,'headless',undefined,f.proc);assert.equal(waited,true);assert.deepEqual(f.killed,[100]);assert.equal(f.launches.length,1);
});
for(const wrong of ['os-parent','argument-parent','executable'] as const)test('unverified Firefox helper fails closed: '+wrong,async t=>{
 const {root,firefox,webextReal,profile}=await setupRoot(t);writeLock(root,{pid:100,mode:'headed'});
 const command=wrong==='executable'?'other-browser -parentPid 101 -profile '+profile:helperCommand(firefox,profile,wrong==='argument-parent'?999:101);
 const f=makeProc([{pid:100,command:launcherCmd(webextReal,firefox,profile,'headed')},{pid:101,command:firefoxCmd(firefox,profile,'headed')},{pid:102,command}]);
 const list=f.proc.list;f.proc.list=()=>list().map(p=>({...p,ppid:wrong==='os-parent'?999:101}));
 await assert.rejects(ensureFirefox(root,'headless',undefined,f.proc),{code:'PROFILE_BUSY'});assert.equal(f.killed.length,0);assert.equal(f.launches.length,0);
});

for(const from of ['headed','headless'] as const)test('restart verifies session flush before launcher signal from '+from,async t=>{
 const {root,firefox,webextReal,profile}=await setupRoot(t);writeLock(root,{pid:100,mode:from});
 const f=makeProc([{pid:100,command:launcherCmd(webextReal,firefox,profile,from)},{pid:101,command:firefoxCmd(firefox,profile,from)}]);
 const kill=f.proc.kill;f.proc.kill=(pid,signal)=>{assert.equal(f.procs.has(101),false);assert.equal(f.proc.checkpoint(profile).complete,true);kill(pid,signal);};
 await ensureFirefox(root,from==='headed'?'headless':'headed',undefined,f.proc);
 assert.deepEqual(f.quits,[101]);assert.deepEqual(f.killed,[100]);assert.equal(fs.existsSync(path.join(root,'runtime.shutdown.json')),false);
});
test('missing final session write blocks relaunch and remains blocked on the next call',async t=>{
 const {root,firefox,webextReal,profile}=await setupRoot(t);writeLock(root,{pid:100,mode:'headed'});
 const f=makeProc([{pid:100,command:launcherCmd(webextReal,firefox,profile,'headed')},{pid:101,command:firefoxCmd(firefox,profile,'headed')}],{noFlush:true});
 await assert.rejects(ensureFirefox(root,'headless',undefined,f.proc),{code:'BROWSER_CONNECTION_REQUIRED'});
 assert.equal(f.launches.length,0);assert.equal(f.killed.length,0);assert.equal(readLock(root).mode,undefined);
 await assert.rejects(ensureFirefox(root,'headless',undefined,f.proc),{code:'BROWSER_CONNECTION_REQUIRED'});
 assert.equal(f.launches.length,0);assert.deepEqual(f.quits,[101]);
});
test('lost Quit acknowledgement succeeds only with actual exit and fresh session write',async t=>{
 const {root,firefox,webextReal,profile}=await setupRoot(t);writeLock(root,{pid:100,mode:'headed'});
 const f=makeProc([{pid:100,command:launcherCmd(webextReal,firefox,profile,'headed')},{pid:101,command:firefoxCmd(firefox,profile,'headed')}],{lostAck:true});
 await ensureFirefox(root,'headless',undefined,f.proc);assert.equal(f.launches.length,1);assert.deepEqual(f.quits,[101]);
});
test('a later call retries a stalled normal Quit once, without force or relaunch',async t=>{
 const {root,firefox,webextReal,profile}=await setupRoot(t);writeLock(root,{pid:100,mode:'headed'});
 const f=makeProc([{pid:100,command:launcherCmd(webextReal,firefox,profile,'headed')},{pid:101,command:firefoxCmd(firefox,profile,'headed')}],{kill:'ignore'});
 for(let i=0;i<2;i++)await assert.rejects(ensureFirefox(root,'headless',undefined,f.proc),{code:'BROWSER_CONNECTION_REQUIRED'});
 assert.deepEqual(f.quits,[101,101]);assert.deepEqual(f.killed,[]);assert.equal(f.launches.length,0);
});
test('legacy launcher without any verified child is preserved instead of signalled',async t=>{
 const {root,firefox,webextReal,profile}=await setupRoot(t);writeLock(root,{pid:100});
 const f=makeProc([{pid:100,command:launcherCmd(webextReal,firefox,profile,'headed')}]);
 await assert.rejects(ensureFirefox(root,'headless',undefined,f.proc),{code:'BROWSER_CONNECTION_REQUIRED'});
 assert.deepEqual(f.killed,[]);assert.deepEqual(f.quits,[]);assert.equal(f.launches.length,0);
});
test('late child during a mode switch gets normal Quit before launcher cleanup',async t=>{
 const {root,firefox,webextReal,profile}=await setupRoot(t);writeLock(root,{pid:100,mode:'headed'});let added=false;
 const f=makeProc([{pid:100,command:launcherCmd(webextReal,firefox,profile,'headed')}],{onSleep:procs=>{if(!added){added=true;procs.set(101,firefoxCmd(firefox,profile,'headed'));}}});
 await ensureFirefox(root,'headless',undefined,f.proc);assert.deepEqual(f.quits,[101]);assert.deepEqual(f.killed,[100]);assert.equal(f.launches.length,1);
});
for(const suffix of ['', ' -start-debugger-server 6001'])test('missing or ambiguous debugger port never signals Firefox: '+suffix,async t=>{
 const {root,firefox,profile}=await setupRoot(t);writeLock(root,{mode:'headed'});
 const command=suffix?firefoxCmd(firefox,profile,'headed')+suffix:firefoxCmd(firefox,profile,'headed').replace(' -start-debugger-server 6000','');
 const f=makeProc([{pid:101,command}]);await assert.rejects(ensureFirefox(root,'headless',undefined,f.proc),{code:'BROWSER_CONNECTION_REQUIRED'});
 assert.deepEqual(f.quits,[]);assert.deepEqual(f.killed,[]);assert.equal(f.launches.length,0);
});
test('checkpoint reader uses only fresh bounded metadata and stat-only session evidence',async t=>{
 const {profile}=await setupRoot(t),file=path.join(profile,'sessionCheckpoints.json'),session=path.join(profile,'sessionstore.jsonlz4');
 assert.deepEqual(systemProcessRuntime.checkpoint(profile),{modifiedMs:0,complete:false,sessionFile:false});
 fs.writeFileSync(file,JSON.stringify({'sessionstore-final-state-write-complete':true}));fs.writeFileSync(session,'opaque test bytes');
 const evidence=systemProcessRuntime.checkpoint(profile);assert.equal(evidence.complete,true);assert.equal(evidence.sessionFile,true);assert.ok(evidence.modifiedMs>0);
 fs.unlinkSync(file);fs.symlinkSync(session,file);assert.throws(()=>systemProcessRuntime.checkpoint(profile),{code:'BROWSER_CONNECTION_REQUIRED'});
});

for(const requested of ['headed','headless'] as const)test('disappearing startup launcher never authorizes a blind '+requested+' relaunch',async t=>{
 const {root,firefox,webextReal,profile}=await setupRoot(t);writeLock(root,{pid:100,mode:'headed'});
 const f=makeProc([{pid:100,command:launcherCmd(webextReal,firefox,profile,'headed')}],{onSleep:procs=>procs.delete(100)});
 await assert.rejects(ensureFirefox(root,requested,undefined,f.proc),{code:'BROWSER_CONNECTION_REQUIRED'});assert.equal(f.launches.length,0);assert.deepEqual(f.killed,[]);
});
test('a child becoming recognizable after its launcher exits is normally quit before relaunch',async t=>{
 const {root,firefox,webextReal,profile}=await setupRoot(t);writeLock(root,{pid:100,mode:'headed'});let sleeps=0;
 const f=makeProc([{pid:100,command:launcherCmd(webextReal,firefox,profile,'headed')}],{onSleep:procs=>{sleeps++;if(sleeps===1)procs.delete(100);if(sleeps===2)procs.set(101,firefoxCmd(firefox,profile,'headed'));}});
 await ensureFirefox(root,'headed',undefined,f.proc);assert.deepEqual(f.quits,[101]);assert.deepEqual(f.killed,[]);assert.equal(f.launches.length,1);
});

test('cancellation after gate persistence but before dispatch is recoverable by the next call',async t=>{
 const {root,firefox,webextReal,profile}=await setupRoot(t);writeLock(root,{pid:100,mode:'headed'});
 const f=makeProc([{pid:100,command:launcherCmd(webextReal,firefox,profile,'headed')},{pid:101,command:firefoxCmd(firefox,profile,'headed')}]);
 const normal=f.proc.quit,ac=new AbortController();f.proc.quit=async input=>{input.beforeQuit();ac.abort();throw Error('aborted before write');};
 await assert.rejects(ensureFirefox(root,'headless',ac.signal,f.proc),{code:'CANCELLED'});
 const before=JSON.parse(fs.readFileSync(path.join(root,'runtime.shutdown.json'),'utf8'));assert.equal(before.modifiedMs,1);assert.equal(f.launches.length,0);assert.deepEqual(f.quits,[]);
 f.proc.quit=async input=>{const retryGate=JSON.parse(fs.readFileSync(path.join(root,'runtime.shutdown.json'),'utf8'));assert.deepEqual(retryGate,before);return normal(input);};
 await ensureFirefox(root,'headless',undefined,f.proc);assert.deepEqual(f.quits,[101]);assert.equal(f.launches.length,1);assert.equal(fs.existsSync(path.join(root,'runtime.shutdown.json')),false);
});
test('pending shutdown of an already exited browser completes without another Quit',async t=>{
 const {root,firefox,webextReal,profile}=await setupRoot(t);writeLock(root,{pid:100,mode:'headed'});
 const f=makeProc([{pid:100,command:launcherCmd(webextReal,firefox,profile,'headed')}]);
 writePrivate(path.join(root,'runtime.shutdown.json'),JSON.stringify({version:1,pid:101,launcherPid:100,modifiedMs:1}));
 f.proc.checkpoint=()=>({modifiedMs:2,complete:true,sessionFile:true});
 await ensureFirefox(root,'headless',undefined,f.proc);assert.deepEqual(f.quits,[]);assert.deepEqual(f.killed,[100]);assert.equal(f.launches.length,1);
});
test('pending shutdown never quits a different browser PID',async t=>{
 const {root,firefox,webextReal,profile}=await setupRoot(t);writeLock(root,{pid:100,mode:'headed'});
 const f=makeProc([{pid:100,command:launcherCmd(webextReal,firefox,profile,'headed')},{pid:102,command:firefoxCmd(firefox,profile,'headed')}]);
 writePrivate(path.join(root,'runtime.shutdown.json'),JSON.stringify({version:1,pid:101,launcherPid:100,modifiedMs:1}));
 await assert.rejects(ensureFirefox(root,'headless',undefined,f.proc),{code:'BROWSER_CONNECTION_REQUIRED'});assert.deepEqual(f.quits,[]);assert.deepEqual(f.killed,[]);assert.equal(f.launches.length,0);
});

test('after an extension update a live owned Firefox in the requested mode is restarted, not reused',async t=>{
 const {root,firefox,webextReal,profile}=await setupRoot(t);
 writeLock(root,{pid:100,startedAt:1,mode:'headless'});
 const next=path.join(root,'bundle-next');fs.mkdirSync(next);
 fs.writeFileSync(path.join(next,'worker.js'),'// newer worker\n');
 fs.writeFileSync(path.join(next,'manifest.json'),JSON.stringify({manifest_version:2,name:'x',version:'1.0'}));
 assert.equal(updateFirefoxExtension(root,next),'updated');
 const f=makeProc([
  {pid:100,command:launcherCmd(webextReal,firefox,profile,'headless')},
  {pid:101,command:firefoxCmd(firefox,profile,'headless')},
 ],{forward:{100:101}});
 const r=await ensureFirefox(root,'headless',undefined,f.proc);
 assert.notEqual(r.pid,100);assert.equal(f.launches.length,1);
 assert.equal(readLock(root).mode,'headless');
});
