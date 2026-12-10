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
  mapsStatus=['enrolled'] as string[]|string,platform=undefined as string|undefined}={}){
  // An ordinary working folder under the checkout's ignored .dev; the leaf must not already exist.
  const parent=path.resolve(import.meta.dirname,'../../../.dev/test-work/setup-interface');
  fs.mkdirSync(parent,{recursive:true});
  const root=path.join(fs.realpathSync(parent),`${process.pid}-${randomUUID()}`);
  fs.mkdirSync(root,{mode:0o700});
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  for(const folder of ['scripts','bin','fake-bin','packages/browser-extension'])fs.mkdirSync(path.join(root,folder),{recursive:true});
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
  const platformOverride=platform?['--import',`data:text/javascript,Object.defineProperty(process,"platform",{value:${JSON.stringify(platform)}})`]:[];
  return {
    run:(...options:string[])=>spawnSync(process.execPath,[...platformOverride,path.join(root,'scripts/setup.mjs'),...options],{encoding:'utf8',env:{...process.env,PATH:path.join(root,'fake-bin')+path.delimiter+process.env.PATH,TMPDIR:root}}),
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
    assert.deepEqual(f.calls(),[['uv','--version'],['npm','ci'],['uv','sync','--frozen'],['build.mjs'],['device-state','migrate-slack']]);
    const output=result.stdout+result.stderr;
    assert.match(output,message);
    assert.doesNotMatch(output,/UNTRUSTED_CHILD_STDOUT|UNTRUSTED_CHILD_STDERR|connection is verified/);
    if(name==='busy'){
      assert.match(output,/Repository installation is complete/);
      assert.match(output,/Retry \.\/bin\/device-state migrate-slack/);
      assert.doesNotMatch(output,/Saved Slack state is prepared|ready|verified/);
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

const installed=[['uv','--version'],['npm','ci'],['uv','sync','--frozen'],['build.mjs'],['device-state','migrate-slack']];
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
