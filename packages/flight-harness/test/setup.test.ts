import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {parseArgs} from '../src/args.js';
// @ts-expect-error Setup is standalone JavaScript and runs without npm dependencies.
import {setupCredentials, installRepository, assessConnectionPreparation, setupMaps, setupOptions} from '../../../scripts/setup.mjs';

test('setup gates installation on valid identity and real Keychain acceptance',async()=>{
  const identity={version:1,name:'Personal Assistant Local Code Signing',fingerprint:'A'.repeat(40)};
  let calls:string[]=[];
  const run=async(label:string,file:string,args:string[])=>{calls.push(label);if(label.includes('Verify Keychain'))throw Error('Fixture acceptance failed');};
  await assert.rejects(setupCredentials({root:'/fixture',node:'/fixture/node',run,readIdentity:()=>identity}));
  assert.equal(calls.some(x=>x.startsWith('Install credential')),false);
  calls=[];
  await assert.rejects(setupCredentials({root:'/fixture',node:'/fixture/node',run,readIdentity:()=>({...identity,fingerprint:'bad'})}));
  assert.equal(calls.length,1);
  const argsByStep:string[][]=[];
  await setupCredentials({root:'/fixture',node:'/fixture/node',run:async(label:string,file:string,args:string[])=>{argsByStep.push(args);},readIdentity:()=>identity});
  const install=argsByStep.at(-1)!;
  assert.ok(install.includes('--install'));
  assert.equal(install.includes('--upgrade-accessor'),false,'Routine setup must never upgrade the native accessor silently');
  assert.equal(install.some(x=>x.includes('password')),false);
});

test('native authorization is explicit maintenance with source/profile and no password flags',()=>{
  assert.equal(parseArgs(['auth','migrate','--source','alaska','--profile','fixture']).kind,'auth-migrate');
  assert.throws(()=>parseArgs(['auth','migrate','--profile','fixture']));
  assert.throws(()=>parseArgs(['auth','migrate','--source','alaska','--profile','fixture','--password','fixture']));
});

test('all independent installation steps finish before connection preparation',async()=>{
  const calls:string[]=[];
  await installRepository({root:'/fixture',node:'/fixture/node',credentials:true,
    run:async(label:string)=>{calls.push(label);},
    readIdentity:()=>({version:1,name:'Personal Assistant Local Code Signing',fingerprint:'A'.repeat(40)}),
  });
  assert.deepEqual(calls,[
    'Install JavaScript dependencies','Install Python environment with uv','Build browser extension',
    'Configure local signing identity','Build credential worker','Verify Keychain access across worker updates',
    'Install Keychain Accessor and credential worker',
  ]);
});

// mapsStatus: the fake bin/route-plan's status for each successive call (the last one repeats).
// platform: the platform setup.mjs observes; the default is the real one.
function setupFixture(t:TestContext,{status=0,stdout=JSON.stringify({status:'complete'}),stderr='UNTRUSTED_CHILD_STDERR',buildStatus=0,
  mapsStatus=['enrolled'] as string[]|string,platform=undefined as string|undefined,registration='present'}={}){
  // An ordinary working folder under the checkout's ignored .dev; the leaf must not already exist.
  const parent=path.resolve(import.meta.dirname,'../../../.dev/test-work/setup-interface');
  fs.mkdirSync(parent,{recursive:true});
  const root=path.join(fs.realpathSync(parent),`${process.pid}-${randomUUID()}`);
  fs.mkdirSync(root,{mode:0o700});
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  for(const folder of ['scripts','bin','fake-bin','packages/browser-extension','home','.codex'])fs.mkdirSync(path.join(root,folder),{recursive:true});
  fs.copyFileSync(new URL('../../../scripts/setup.mjs',import.meta.url),path.join(root,'scripts/setup.mjs'));
  const log=path.join(root,'calls.jsonl');
  const record=`import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(log)},JSON.stringify([process.argv[1].split('/').at(-1),...process.argv.slice(2)])+'\\n');\n`;
  const executable=(file:string,body:string)=>fs.writeFileSync(path.join(root,file),'#!/usr/bin/env node\n'+record+body,{mode:0o700});
  // This fixture is isolated from real package managers, saved state and providers.
  executable('fake-bin/npm','process.exitCode=0;');
  executable('fake-bin/uv','process.exitCode=0;');
  executable('packages/browser-extension/build.mjs',`process.exitCode=${buildStatus};`);
  executable('bin/device-state',`process.stderr.write(${JSON.stringify(stderr)});process.stdout.write(${JSON.stringify(stdout)});process.exitCode=${status};`);
  const statuses=typeof mapsStatus==='string'?[mapsStatus]:mapsStatus, counter=path.join(root,'maps-calls');
  executable('bin/route-plan',`const statuses=${JSON.stringify(statuses)};const index=fs.existsSync(${JSON.stringify(counter)})?Number(fs.readFileSync(${JSON.stringify(counter)},'utf8')):0;
fs.writeFileSync(${JSON.stringify(counter)},String(index+1));const status=statuses[Math.min(index,statuses.length-1)];
process.stdout.write(JSON.stringify({schema_version:'route-plan.v1',status,message:'UNTRUSTED_MAPS_OUTPUT'}));process.exitCode=['enrolled','authorized'].includes(status)?0:2;`);
  fs.symlinkSync(process.execPath,path.join(root,'fake-bin/node'));
  const home=path.join(root,'home'), command=path.join(root,'bin/pa-tools');
  if(registration!=='missing'){
    executable('fake-bin/codex',`process.stdout.write('fixture client');`);
    executable('fake-bin/claude',`if(process.argv[2]==='mcp'){
const file=process.env.HOME+'/.claude.json';const value=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{};
const keyFile=process.cwd()+'/claude-project-key';const key=fs.existsSync(keyFile)?fs.readFileSync(keyFile,'utf8'):process.cwd();
value.projects??={};value.projects[key]??={};value.projects[key].mcpServers??={};
if(value.projects[key].mcpServers.pa)process.exit(1);
value.projects[key].mcpServers.pa={type:'stdio',command:process.argv.at(-1),args:[],env:{}};
fs.writeFileSync(file,JSON.stringify(value));}process.stdout.write('fixture client');`);
  }
  if(registration==='present'){
    fs.writeFileSync(path.join(root,'.codex/config.toml'),`[mcp_servers.pa]\ncommand = ${JSON.stringify(command)}\nargs = []\n`);
    fs.writeFileSync(path.join(home,'.claude.json'),JSON.stringify({projects:{[root]:{mcpServers:{pa:{command,args:[]}}}}}));
  }
  const bootstrap=`import os from 'node:os';const original=os.userInfo;os.userInfo=()=>({...original(),homedir:${JSON.stringify(home)}});`+
    (platform?`Object.defineProperty(process,'platform',{value:${JSON.stringify(platform)}});`:'');
  return {
    root,home,command,
    run:(...options:string[])=>spawnSync(process.execPath,['--import',`data:text/javascript,${encodeURIComponent(bootstrap)}`,path.join(root,'scripts/setup.mjs'),...options],{encoding:'utf8',env:{...process.env,PATH:path.join(root,'fake-bin'),HOME:home,TMPDIR:root}}),
    calls:()=>fs.readFileSync(log,'utf8').trim().split('\n').map(line=>JSON.parse(line)),
  };
}

for(const [name,status,value,exit,message] of [
  ['complete',0,{status:'complete'},0,/Saved Slack state is prepared/],
  ['busy',2,{status:'busy',message:'Saved connections are busy. Retry after the other operation completes.'},0,/Slack connection checking is deferred/],
  ['conflict',1,{status:'error',message:'Conflicting Slack credentials. Existing files were preserved.'},1,/connection remains unresolved.*Conflicting Slack credentials/],
] as const){
  test(`setup ${name} result on ${status === 0 ? 'stdout' : 'stderr'} preserves finished installation and gives accurate connection status`,t=>{
    // Slack-only behavior: a non-macOS platform has no default Maps stage.
    const f=setupFixture(t,{platform:'linux',status,...(status===0 ? {stdout:JSON.stringify(value)} : {stdout:'UNTRUSTED_CHILD_STDOUT',stderr:JSON.stringify(value)})});
    const result=f.run();
    assert.equal(result.status,exit,result.stderr);
    assert.deepEqual(f.calls(),[['uv','--version'],['npm','ci'],['uv','sync','--frozen'],['build.mjs'],['codex','--version'],['claude','--version'],['device-state','migrate-slack']]);
    const output=result.stdout+result.stderr;
    assert.match(output,message);
    assert.doesNotMatch(output,/UNTRUSTED_CHILD_STDOUT|UNTRUSTED_CHILD_STDERR|connection is verified/);
    if(name==='busy'){
      assert.match(output,/Repository installation is complete/);
      assert.match(output,/Retry \.\/bin\/device-state migrate-slack/);
      assert.doesNotMatch(output,/Saved Slack state is prepared|\bready\b|\bverified\b/);
    }
    if(name==='conflict')assert.match(output,/Installation finished/);
  });
}

test('setup keeps raw or mismatched helper output private and reports unresolved connection',t=>{
  for(const result of [
    {status:1,stderr:'UNTRUSTED_RAW_OUTPUT'},
    {status:0,stdout:JSON.stringify({status:'busy',message:'UNTRUSTED_RAW_OUTPUT'})},
    {status:2,stderr:JSON.stringify({status:'complete',message:'UNTRUSTED_RAW_OUTPUT'})},
    {status:1,stderr:JSON.stringify({status:'unknown',message:'UNTRUSTED_RAW_OUTPUT'})},
    {status:1,stderr:JSON.stringify({status:'error',message:'UNTRUSTED_RAW_OUTPUT\nMore output'})},
    {status:0,stderr:JSON.stringify({status:'complete',message:'UNTRUSTED_RAW_OUTPUT'})},
    {status:2,stdout:JSON.stringify({status:'busy',message:'UNTRUSTED_RAW_OUTPUT'})},
    {status:1,stdout:JSON.stringify({status:'error',message:'UNTRUSTED_RAW_OUTPUT'})},
  ]){
    const assessed=assessConnectionPreparation(result);
    assert.equal(assessed.status,'error');
    assert.doesNotMatch(assessed.message,/UNTRUSTED/);
  }
  const f=setupFixture(t,{status:1,stdout:'UNTRUSTED_RAW_OUTPUT'});
  const result=f.run();
  assert.equal(result.status,1);
  assert.match(result.stderr,/Installation finished.*connection remains unresolved/);
  assert.doesNotMatch(result.stdout+result.stderr,/UNTRUSTED/);
});

for(const stream of ['stdout','stderr'] as const){
  test(`setup does not parse or expose oversized helper ${stream}`,t=>{
    const status=stream==='stdout'?0:2;
    const value=stream==='stdout'?{status:'complete'}:{status:'busy',message:'Deferred.'};
    const f=setupFixture(t,{status,[stream]:' '.repeat(65_537)+JSON.stringify({...value,private:'UNTRUSTED_OVERSIZED_OUTPUT'})});
    const result=f.run();
    assert.equal(result.status,1);
    assert.match(result.stderr,/Installation finished.*connection remains unresolved/);
    assert.doesNotMatch(result.stdout+result.stderr,/UNTRUSTED|checking is deferred|Saved Slack state is prepared/);
  });
}

test('failed independent build does not start saved-connection preparation',t=>{
  const f=setupFixture(t,{buildStatus:1});
  const result=f.run();
  assert.equal(result.status,1);
  assert.deepEqual(f.calls(),[['uv','--version'],['npm','ci'],['uv','sync','--frozen'],['build.mjs']]);
  assert.match(result.stderr,/Setup did not complete/);
  assert.doesNotMatch(result.stdout+result.stderr,/installation is complete|Installation finished|connection remains unresolved/);
});

test('setup options: --maps is independent of --credentials and unknown or repeated options are refused',()=>{
  assert.deepEqual(setupOptions([]),{credentials:false,maps:false});
  assert.deepEqual(setupOptions(['--maps']),{credentials:false,maps:true});
  assert.deepEqual(setupOptions(['--maps','--credentials']),{credentials:true,maps:true});
  for(const argv of [['--maps','--maps'],['--map'],['--maps','extra']])assert.equal(setupOptions(argv),undefined);
});

const installed=[['uv','--version'],['npm','ci'],['uv','sync','--frozen'],['build.mjs'],['codex','--version'],['claude','--version'],['device-state','migrate-slack']];
const statusCall=['route-plan','auth','status','--json'], authorizeCall=['route-plan','auth','authorize','--json'];
// Plain setup and --maps on macOS (simulated where needed), with no credential install steps.
for(const [name,options,mapsStatus,exit,calls,message] of [
  ['default, ready: no dialog',[],['enrolled'],0,[statusCall],/Google Maps key access is ready/],
  ['default, denied: consent then a fresh check',[],['keychain_access_denied','authorized','enrolled'],0,[statusCall,authorizeCall,statusCall],
    /macOS will ask once[\s\S]*Always Allow[\s\S]*authorized and verified without a prompt/],
  ['default, missing key: unconfigured, never enrolled',[],['setup_required'],0,[statusCall],
    /Google Maps is not configured on this device[\s\S]*docs\/setup\.md[\s\S]*bin\/route-plan auth enroll/],
  ['default, cancelled consent',[],['keychain_interaction_required','keychain_cancelled'],1,[statusCall,authorizeCall],
    /Google Maps key setup is unresolved\. [^\n]*cancelled at the macOS dialog\. Run npm run setup again/],
  ['default, fresh check still denied',[],['keychain_access_denied','authorized','keychain_access_denied'],1,[statusCall,authorizeCall,statusCall],
    /Google Maps key setup is unresolved\. macOS approved one read, but a fresh prompt-free check still failed/],
  ['default, unavailable Keychain',[],['keychain_unavailable'],1,[statusCall],/Google Maps key setup is unresolved\. macOS Keychain is unavailable/],
  ['--maps, ready',['--maps'],['enrolled'],0,[statusCall],/Google Maps key access is ready/],
  ['--maps, missing key fails',['--maps'],['setup_required'],1,[statusCall],
    /Google Maps key setup is unresolved\. No Google Maps key is enrolled[\s\S]*docs\/setup\.md[\s\S]*bin\/route-plan auth enroll/],
] as const){
  test(`setup on macOS: ${name}`,t=>{
    const f=setupFixture(t,{platform:'darwin',mapsStatus:[...mapsStatus]});
    const result=f.run(...options);
    const output=result.stdout+result.stderr;
    assert.equal(result.status,exit,output);
    assert.deepEqual(f.calls(),[...installed,...calls]);
    assert.match(output,message);
    assert.match(output,/First-time setup guide: docs\/setup\.md/);
    assert.match(result.stdout,/Repository installation is complete/);
    assert.doesNotMatch(output,/UNTRUSTED|--maps/);
    if(exit!==0||/not configured/.test(output))assert.doesNotMatch(output,/key access is ready|verified without a prompt/);
  });
}

test('setup off macOS: default skips Maps entirely; --maps and --credentials are refused before installation',t=>{
  const f=setupFixture(t,{platform:'linux',mapsStatus:['keychain_access_denied']});
  const result=f.run();
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(f.calls(),installed);
  assert.doesNotMatch(result.stdout+result.stderr,/Google Maps/);
  for(const [option,message] of [['--maps',/Google Maps key setup currently requires macOS/],['--credentials',/Credential setup currently requires macOS/]] as const){
    const g=setupFixture(t,{platform:'linux'});
    const refused=g.run(option);
    assert.equal(refused.status,2);
    assert.match(refused.stderr,message);
    assert.throws(()=>g.calls(),/ENOENT/,'no setup step ran');
  }
});

test('setup help names the guide, the automatic Maps check and both options',t=>{
  const result=setupFixture(t).run('--help');
  assert.equal(result.status,0);
  assert.match(result.stdout,/First-time guide: docs\/setup\.md/);
  assert.match(result.stdout,/On macOS it also checks[\s\S]*Google Maps key[\s\S]*unconfigured/);
  assert.match(result.stdout,/--credentials[\s\S]*--maps makes the Google Maps check required/);
});

function mapsRun(...responses:Array<{code:number,status?:string,stdout?:string}>){
  const calls:Array<{label:string,args:string[]}>=[];
  const run=async(label:string,file:string,args:string[],options:{capture?:boolean})=>{
    assert.equal(file,'/fixture/bin/route-plan');
    assert.equal(options.capture,true);
    calls.push({label,args});
    const response=responses.shift();
    if(!response)throw Error('Unexpected Maps step');
    return {status:response.code,stdout:response.stdout ?? JSON.stringify({schema_version:'route-plan.v1',status:response.status,message:'UNTRUSTED_MAPS_OUTPUT'}),stderr:''};
  };
  return {run,calls};
}
const notices=()=>{const lines:string[]=[];return {lines,notify:(line:string)=>{lines.push(line);}};};

test('Maps stage: readable key needs no dialog; a missing key is unconfigured by default, an error when required, never enrolled',async()=>{
  for(const [status,code,required,expected] of [['enrolled',0,false,'complete'],['enrolled',0,true,'complete'],
    ['setup_required',2,false,'unconfigured'],['setup_required',2,true,'error']] as const){
    const f=mapsRun({code,status}), n=notices();
    const result=await setupMaps({root:'/fixture',run:f.run,required,notify:n.notify});
    assert.equal(result.status,expected);
    assert.deepEqual(f.calls.map(call=>call.args),[['auth','status','--json']]);
    assert.deepEqual(n.lines,[]);
    assert.doesNotMatch(result.message,/UNTRUSTED|optional|--maps/);
    if(status==='setup_required')assert.match(result.message,/docs\/setup\.md[\s\S]*bin\/route-plan auth enroll[\s\S]*npm run setup/);
  }
});

test('Maps stage: denied access gets one OS-dialog notice, authorization, then a fresh prompt-free status',async()=>{
  for(const denied of ['keychain_access_denied','keychain_interaction_required']){
    const f=mapsRun({code:2,status:denied},{code:0,status:'authorized'},{code:0,status:'enrolled'}), n=notices();
    const result=await setupMaps({root:'/fixture',run:f.run,notify:n.notify});
    assert.deepEqual(result,{status:'complete',message:'Google Maps key access is authorized and verified without a prompt.'});
    assert.deepEqual(f.calls.map(call=>call.args),[['auth','status','--json'],['auth','authorize','--json'],['auth','status','--json']]);
    assert.equal(n.lines.length,1);
    assert.match(n.lines[0]!,/macOS will ask once[\s\S]*Always Allow/);
  }
});

test('Maps stage: cancelled, failed or unverified authorization is actionable and never complete',async()=>{
  const cases=[
    {responses:[{code:2,status:'keychain_access_denied'},{code:2,status:'keychain_cancelled'}],message:/cancelled at the macOS dialog[\s\S]*npm run setup again/,steps:2},
    {responses:[{code:2,status:'keychain_access_denied'},{code:2,status:'keychain_access_denied'}],message:/did not allow[\s\S]*Always Allow/,steps:2},
    {responses:[{code:2,status:'keychain_access_denied'},{code:2,status:'internal_error'}],message:/could not be confirmed/,steps:2},
    {responses:[{code:2,status:'keychain_access_denied'},{code:0,status:'authorized'},{code:2,status:'keychain_interaction_required'}],message:/fresh prompt-free check still failed/,steps:3},
    {responses:[{code:2,status:'keychain_access_denied'},{code:2,status:'authorized'},],message:/could not be confirmed/,steps:2},
    {responses:[{code:2,status:'keychain_invalid_item'}],message:/unreadable[\s\S]*auth enroll/,steps:1},
    {responses:[{code:2,stdout:'not json UNTRUSTED'}],message:/could not be confirmed/,steps:1},
  ];
  for(const {responses,message,steps} of cases){
    const f=mapsRun(...responses);
    const result=await setupMaps({root:'/fixture',run:f.run,notify:()=>{}});
    assert.equal(result.status,'error');
    assert.match(result.message,message);
    assert.doesNotMatch(result.message,/UNTRUSTED|--maps/);
    assert.equal(f.calls.length,steps);
  }
  const removed=mapsRun({code:2,status:'keychain_access_denied'},{code:2,status:'setup_required'});
  const disappeared=await setupMaps({root:'/fixture',run:removed.run,notify:()=>{}});
  assert.equal(disappeared.status,'error');
  assert.match(disappeared.message,/No Google Maps key is enrolled[\s\S]*auth enroll/);
  assert.equal(removed.calls.length,2);
});

test('normal setup adds only project task entries and a second run is byte-identical',t=>{
  const f=setupFixture(t,{platform:'linux',registration:'empty'});
  const codex=path.join(f.root,'.codex/config.toml'), userCodex=path.join(f.home,'.codex/config.toml');
  const claude=path.join(f.home,'.claude.json');
  const original='# Keep this comment and order.\nmodel = "fixture"\n[mcp_servers.other]\ncommand = "other-command"\n';
  fs.writeFileSync(codex,original);
  fs.mkdirSync(path.dirname(userCodex));
  const personal='model = "personal-model"\n[mcp_servers.other]\ncommand = "personal-other"\n';
  fs.writeFileSync(userCodex,personal);
  const previous={account:{marker:'SYNTHETIC_ACCOUNT_UNCHANGED'},mcpServers:{other:{command:'other'}},
    projects:{[f.root]:{hasTrustDialogAccepted:false,allowedTools:['Read'],mcpServers:{other:{command:'project-other'}}}}};
  fs.writeFileSync(claude,JSON.stringify(previous,null,2));
  const first=f.run();
  assert.equal(first.status,0,first.stdout+first.stderr);
  assert.match(first.stdout,/Codex: registered pa task tools \(trusted project\)\./);
  assert.match(first.stdout,/Claude Code: registered pa task tools \(local project\)\./);
  assert.equal(fs.readFileSync(codex,'utf8'),original+`\n[mcp_servers.pa]\ncommand = ${JSON.stringify(f.command)}\nargs = []\n`);
  assert.equal(fs.readFileSync(userCodex,'utf8'),personal);
  assert.deepEqual(JSON.parse(fs.readFileSync(claude,'utf8')),{
    ...previous,projects:{[f.root]:{...previous.projects[f.root],mcpServers:{other:{command:'project-other'},
      pa:{type:'stdio',command:f.command,args:[],env:{}}}}},
  });
  assert.equal(fs.existsSync(path.join(f.root,'.mcp.json')),false);
  assert.deepEqual(f.calls().filter(call=>call[0]==='claude'&&call[1]==='mcp'),[
    ['claude','mcp','add','--scope','local','--transport','stdio','pa','--',f.command],
  ]);
  const before=[codex,userCodex,claude].map(file=>fs.readFileSync(file,'utf8'));
  const second=f.run();
  assert.equal(second.status,0,second.stderr);
  assert.match(second.stdout,/Codex: pa task tools already present; unchanged\./);
  assert.match(second.stdout,/Claude Code: pa task tools already present; unchanged\./);
  assert.deepEqual([codex,userCodex,claude].map(file=>fs.readFileSync(file,'utf8')),before);
  assert.equal(f.calls().filter(call=>call[0]==='claude'&&call[1]==='mcp').length,1);
});

function linkedSetupFixture(t:TestContext){
  const f=setupFixture(t,{platform:'linux'});
  const main=path.join(f.root,'main'), common=path.join(main,'.git'), gitDir=path.join(common,'worktrees','linked');
  fs.mkdirSync(gitDir,{recursive:true});
  fs.writeFileSync(path.join(f.root,'.git'),`gitdir: ${gitDir}\n`);
  fs.writeFileSync(path.join(gitDir,'gitdir'),path.join(f.root,'.git')+'\n');
  fs.writeFileSync(path.join(f.root,'claude-project-key'),main);
  const outputFile=path.join(f.root,'git-output');
  fs.writeFileSync(outputFile,[gitDir,common,f.root].join('\n')+'\n');
  fs.writeFileSync(path.join(f.root,'fake-bin/git'),'#!/usr/bin/env node\n'+
    `import fs from 'node:fs';fs.appendFileSync(${JSON.stringify(path.join(f.root,'calls.jsonl'))},JSON.stringify(['git',...process.argv.slice(2)])+'\\n');`+
    `process.stdout.write(fs.readFileSync(${JSON.stringify(outputFile)},'utf8'));`,{mode:0o700});
  const config=path.join(f.home,'.claude.json');
  const original={account:{marker:'SYNTHETIC_ACCOUNT_UNCHANGED'},projects:{[main]:{hasTrustDialogAccepted:false,
    mcpServers:{other:{command:'other'},pa:{command:f.command,args:[],env:{},type:'stdio'}}}}};
  fs.writeFileSync(config,JSON.stringify(original,null,2));
  return {...f,main,common,gitDir,outputFile,config,original};
}

test('linked worktree reuses the matching main-project registration without changing config',t=>{
  const f=linkedSetupFixture(t), before=fs.readFileSync(f.config,'utf8');
  const result=f.run();
  assert.equal(result.status,0,result.stdout+result.stderr);
  assert.match(result.stdout,/Claude Code: pa task tools already present; unchanged/);
  assert.equal(fs.readFileSync(f.config,'utf8'),before);
  assert.equal(f.calls().some(call=>call[0]==='claude'&&call[1]==='mcp'),false);
  assert.deepEqual(f.calls().filter(call=>call[0]==='git'),[
    ['git','rev-parse','--path-format=absolute','--git-dir','--git-common-dir','--show-toplevel'],
  ]);
});

test('ordinary checkout keeps its current project key without invoking Git',t=>{
  const f=setupFixture(t,{platform:'linux'});
  fs.mkdirSync(path.join(f.root,'.git'));
  const config=path.join(f.home,'.claude.json'), before=fs.readFileSync(config,'utf8');
  const result=f.run();assert.equal(result.status,0,result.stdout+result.stderr);
  assert.equal(fs.readFileSync(config,'utf8'),before);
  assert.equal(f.calls().some(call=>call[0]==='git'||call[1]==='mcp'),false);
});

test('linked worktree registration is idempotent when the native client writes the shared project key',t=>{
  const f=linkedSetupFixture(t);
  const value=JSON.parse(fs.readFileSync(f.config,'utf8'));delete value.projects[f.main].mcpServers.pa;
  fs.writeFileSync(f.config,JSON.stringify(value));
  const first=f.run();assert.equal(first.status,0,first.stdout+first.stderr);
  assert.match(first.stdout,/Claude Code: registered pa task tools/);
  const before=fs.readFileSync(f.config,'utf8');
  assert.deepEqual(JSON.parse(before),f.original);
  const second=f.run();assert.equal(second.status,0,second.stdout+second.stderr);
  assert.match(second.stdout,/Claude Code: pa task tools already present/);
  assert.equal(fs.readFileSync(f.config,'utf8'),before);
  assert.equal(f.calls().filter(call=>call[0]==='claude'&&call[1]==='mcp').length,1);
});

test('linked worktree refuses conflicts in either local project key and preserves every entry',t=>{
  for(const conflict of ['main','current']){
    const f=linkedSetupFixture(t), value=JSON.parse(fs.readFileSync(f.config,'utf8'));
    const key=conflict==='main'?f.main:f.root;
    value.projects[key]={mcpServers:{pa:{command:'SYNTHETIC_PRIVATE_COMMAND',env:{TOKEN:'SYNTHETIC_PRIVATE_TOKEN'}}}};
    const before=JSON.stringify(value);fs.writeFileSync(f.config,before);
    const result=f.run();assert.equal(result.status,1,result.stdout+result.stderr);
    assert.match(result.stdout,/Claude Code: different pa entry left untouched/);
    assert.equal(fs.readFileSync(f.config,'utf8'),before);
    assert.equal(f.calls().some(call=>call[0]==='claude'&&call[1]==='mcp'),false);
    assert.doesNotMatch(result.stdout+result.stderr,/SYNTHETIC_PRIVATE/);
  }
});

test('unverified linked metadata refuses registration without guessing a project or exposing Git output',t=>{
  for(const defect of ['malformed','failed','wrong-root','submodule','backlink','missing-git']){
    const f=linkedSetupFixture(t), before=fs.readFileSync(f.config,'utf8');
    if(defect==='malformed')fs.writeFileSync(f.outputFile,'SYNTHETIC_PRIVATE_GIT_OUTPUT\n');
    if(defect==='failed')fs.appendFileSync(path.join(f.root,'fake-bin/git'),'process.exitCode=1;');
    if(defect==='wrong-root')fs.writeFileSync(f.outputFile,[f.gitDir,f.common,f.main].join('\n'));
    if(defect==='submodule'){
      const module=path.join(f.common,'modules','submodule');fs.mkdirSync(module,{recursive:true});
      fs.writeFileSync(f.outputFile,[module,module,f.root].join('\n'));
    }
    if(defect==='backlink')fs.writeFileSync(path.join(f.gitDir,'gitdir'),path.join(f.main,'.git'));
    if(defect==='missing-git')fs.unlinkSync(path.join(f.root,'fake-bin/git'));
    const result=f.run();assert.equal(result.status,1,result.stdout+result.stderr);
    assert.match(result.stdout,/Claude Code: task-tool registration could not be confirmed/);
    assert.equal(fs.readFileSync(f.config,'utf8'),before);
    assert.equal(f.calls().some(call=>call[0]==='claude'&&call[1]==='mcp'),false);
    assert.doesNotMatch(result.stdout+result.stderr,/SYNTHETIC_PRIVATE/);
    const log=result.stdout.match(/Setup log: (.+)/)?.[1];assert.ok(log);
    assert.doesNotMatch(fs.readFileSync(log,'utf8'),/SYNTHETIC_PRIVATE/);
  }
});

test('linked metadata deadline terminates the owned Git child and never attempts registration',t=>{
  const f=linkedSetupFixture(t), before=fs.readFileSync(f.config,'utf8');
  const pidFile=path.join(f.root,'git-pid');
  fs.writeFileSync(path.join(f.root,'fake-bin/git'),'#!/usr/bin/env node\n'+
    `import fs from 'node:fs';fs.writeFileSync(${JSON.stringify(pidFile)},String(process.pid));setInterval(()=>{},1000);`,{mode:0o700});
  const started=Date.now(), result=f.run();
  assert.equal(result.status,1,result.stdout+result.stderr);
  assert.ok(Date.now()-started<15_000,'metadata command must not hang setup');
  assert.match(result.stdout,/Claude Code: task-tool registration could not be confirmed/);
  assert.equal(fs.readFileSync(f.config,'utf8'),before);
  assert.equal(f.calls().some(call=>call[0]==='claude'&&call[1]==='mcp'),false);
  const pid=Number(fs.readFileSync(pidFile,'utf8'));
  assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
});

for(const scope of ['project','personal'] as const){
  test(`setup preserves conflicting ${scope} pa entries without exposing their contents`,t=>{
    const f=setupFixture(t,{platform:'linux',registration:'empty'});
    const codex=path.join(scope==='project'?f.root:f.home,'.codex/config.toml');
    fs.mkdirSync(path.dirname(codex),{recursive:true});
    const codexText='[mcp_servers.pa]\ncommand = "SYNTHETIC_PRIVATE_COMMAND"\n[mcp_servers.pa.env]\nTOKEN="SYNTHETIC_PRIVATE_TOKEN"\n';
    fs.writeFileSync(codex,codexText);
    const claude=path.join(f.home,'.claude.json');
    const entry={command:'SYNTHETIC_PRIVATE_COMMAND',env:{TOKEN:'SYNTHETIC_PRIVATE_TOKEN'}};
    const claudeText=JSON.stringify(scope==='project'?{projects:{[f.root]:{mcpServers:{pa:entry}}}}:{mcpServers:{pa:entry}});
    fs.writeFileSync(claude,claudeText);
    const result=f.run();
    assert.equal(result.status,1,result.stderr);
    for(const client of ['Codex','Claude Code'])assert.ok(result.stdout.includes(`${client}: different pa entry left untouched; task-tool setup is unresolved.`));
    assert.equal(fs.readFileSync(codex,'utf8'),codexText);
    assert.equal(fs.readFileSync(claude,'utf8'),claudeText);
    assert.equal(f.calls().some(call=>call[0]==='claude'&&call[1]==='mcp'),false);
    assert.doesNotMatch(result.stdout+result.stderr,/SYNTHETIC_PRIVATE/);
    const log=result.stdout.match(/Setup log: (.+)/)?.[1];
    assert.ok(log);
    assert.doesNotMatch(fs.readFileSync(log,'utf8'),/SYNTHETIC_PRIVATE/);
  });
}

test('setup leaves invalid config untouched and reports unresolved registration',t=>{
  const f=setupFixture(t,{platform:'linux',registration:'empty'});
  const files=[path.join(f.root,'.codex/config.toml'),path.join(f.home,'.claude.json')];
  for(const file of files)fs.writeFileSync(file,'SYNTHETIC_INVALID_CONFIG');
  const result=f.run();
  assert.equal(result.status,1);
  assert.equal((result.stdout.match(/registration could not be confirmed/g)??[]).length,2);
  for(const file of files)assert.equal(fs.readFileSync(file,'utf8'),'SYNTHETIC_INVALID_CONFIG');
  assert.doesNotMatch(result.stdout+result.stderr,/SYNTHETIC_INVALID_CONFIG/);
  assert.equal(f.calls().some(call=>call[0]==='claude'&&call[1]==='mcp'),false);
});

test('missing optional clients are reported without failing default setup or installing clients',t=>{
  const f=setupFixture(t,{platform:'linux',registration:'missing'});
  const result=f.run();
  assert.equal(result.status,0,result.stderr);
  for(const client of ['Codex','Claude Code'])assert.ok(result.stdout.includes(`${client}: client not found; task-tool registration skipped (unavailable).`));
  assert.equal(fs.existsSync(path.join(f.root,'.codex/config.toml')),false);
  assert.equal(fs.existsSync(path.join(f.home,'.claude.json')),false);
  assert.deepEqual(f.calls(),[['uv','--version'],['npm','ci'],['uv','sync','--frozen'],['build.mjs'],['device-state','migrate-slack']]);
});

test('registration command failures stay private and do not prevent the retained Maps stage',t=>{
  const f=setupFixture(t,{platform:'darwin',registration:'empty'});
  fs.writeFileSync(path.join(f.root,'fake-bin/claude'),
    '#!/usr/bin/env node\nif(process.argv[2]!=="--version"){process.stdout.write("SYNTHETIC_PRIVATE_OUTPUT");process.stderr.write("SYNTHETIC_PRIVATE_ERROR");process.exitCode=1;}\n',
    {mode:0o700});
  const result=f.run();
  assert.equal(result.status,1);
  assert.match(result.stdout,/Claude Code: task-tool registration could not be confirmed/);
  assert.match(result.stdout,/Google Maps key access is ready/);
  assert.equal(fs.existsSync(path.join(f.home,'.claude.json')),false);
  assert.doesNotMatch(result.stdout+result.stderr,/SYNTHETIC_PRIVATE/);
  const log=result.stdout.match(/Setup log: (.+)/)?.[1];
  assert.ok(log);
  assert.doesNotMatch(fs.readFileSync(log,'utf8'),/SYNTHETIC_PRIVATE/);
});

test('malformed configuration sections and symlinked configs are left untouched',t=>{
  for(const kind of ['section','symlink']){
    const f=setupFixture(t,{platform:'linux',registration:'empty'});
    const codex=path.join(f.root,'.codex/config.toml'),claude=path.join(f.home,'.claude.json');
    const original=kind==='section'?['mcp_servers = []\n','{"mcpServers":[]}']:['# preserved\n','{}'];
    for(const [index,file] of [codex,claude].entries()){
      if(kind==='symlink'){
        fs.writeFileSync(file+'.target',original[index]!);
        fs.symlinkSync(file+'.target',file);
      }else fs.writeFileSync(file,original[index]!);
    }
    const result=f.run();
    assert.equal(result.status,1,result.stderr);
    assert.equal((result.stdout.match(/registration could not be confirmed/g)??[]).length,2);
    for(const [index,file] of [codex,claude].entries())assert.equal(fs.readFileSync(file,'utf8'),original[index]);
    assert.equal(f.calls().some(call=>call[0]==='claude'&&call[1]==='mcp'),false);
  }
});
