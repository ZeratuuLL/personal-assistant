import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import test, {type TestContext} from 'node:test';
import {Sessions} from '../src/session.js';
import {runLayer} from '../src/layers/dispatch.js';
import {layerJSON,renderLayer} from '../src/layers/render.js';
import {layerCacheFile} from '../src/layers/cache.js';
import {hotelConnectorSetup} from '../src/browser-connection.js';
import {runConnectorCommand} from '../src/connector-install.js';
import {layerFixture,layerQuery} from './fixtures/layers.js';

function store(t:TestContext){
 const root=path.resolve('.dev',`hotel-alias-${randomUUID()}`);
 fs.mkdirSync(root,{recursive:true,mode:0o700});t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 return new Sessions(root);
}
const marker=(sessions:Sessions,source:string,profile:string)=>path.join(sessions.directory(source,profile),'.harness-profile.json');
function alias(sessions:Sessions,source:string,profile:string,name:string){
 const file=marker(sessions,source,profile),value=JSON.parse(fs.readFileSync(file,'utf8'));
 fs.writeFileSync(file,JSON.stringify({...value,canonicalAlias:name}));
}

test('a public name preserves the stored key, marker fields and directory; missing and conflicting targets refuse',async t=>{
 const sessions=store(t),directory=sessions.ensure('ihg','old_name');
 const file=marker(sessions,'ihg','old_name'),before=JSON.parse(fs.readFileSync(file,'utf8')),inode=fs.statSync(directory).ino;
 before.extra={preserve:true};fs.writeFileSync(file,JSON.stringify(before));
 await sessions.renameAlias('ihg','old_name','new.name');
 assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),{...before,canonicalAlias:'new.name'});
 assert.equal(fs.statSync(directory).ino,inode);assert.equal(fs.existsSync(sessions.directory('ihg','new.name')),false);
 assert.deepEqual(sessions.list('ihg'),['new.name']);
 for(const name of ['new.name','old_name'])assert.equal(sessions.select('ihg',name).profile,'old_name');
 await assert.rejects(sessions.renameAlias('ihg','absent','another'),{code:'PROFILE_MISMATCH'});
 assert.equal(fs.existsSync(sessions.directory('ihg','absent')),false);
 sessions.ensure('ihg','occupied');
 await assert.rejects(sessions.renameAlias('ihg','old_name','occupied'),{code:'PROFILE_MISMATCH'});
 assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).canonicalAlias,'new.name');
});

test('duplicate aliases and another physical key refuse without choosing either account',t=>{
 const sessions=store(t);sessions.ensure('ihg','first');sessions.ensure('ihg','second');
 alias(sessions,'ihg','first','public');alias(sessions,'ihg','second','public');
 for(const name of ['public','first','second'])assert.throws(()=>sessions.select('ihg',name),{code:'PROFILE_MISMATCH'});
 alias(sessions,'ihg','second','other');alias(sessions,'ihg','first','second');
 for(const name of ['first','second','other'])assert.throws(()=>sessions.select('ihg',name),{code:'PROFILE_MISMATCH'});
});

test('unsafe markers refuse and a pinned selection refuses a changed alias',async t=>{
 const sessions=store(t);sessions.ensure('ihg','old');alias(sessions,'ihg','old','public');
 const selected=sessions.select('ihg','public'),pinned=sessions.pinned(selected),file=marker(sessions,'ihg','old');
 alias(sessions,'ihg','old','changed');
 await assert.rejects(pinned.locked('ihg','old',async()=>assert.fail('changed selection admitted')),{code:'PROFILE_MISMATCH'});
 alias(sessions,'ihg','old','../escape');assert.throws(()=>sessions.select('ihg','old'),{code:'PROFILE_MISMATCH'});
 alias(sessions,'ihg','old','public');fs.chmodSync(file,0o644);assert.throws(()=>sessions.select('ihg','old'),{code:'PROFILE_MISMATCH'});
 fs.chmodSync(file,0o600);fs.renameSync(file,file+'.saved');fs.symlinkSync(file+'.saved',file);
 assert.throws(()=>sessions.select('ihg','public'),{code:'PROFILE_MISMATCH'});
});

test('aliases reuse old cache keys and provider sessions while public continuation output stays canonical',async t=>{
 const f=layerFixture(t);f.sessions.ensure('ihg','synthetic');
 await f.search();const file=layerCacheFile(f.sessions,'ihg','synthetic'),before=fs.readFileSync(file);
 alias(f.sessions,'ihg','synthetic','public.name');
 const targets=[{source:'ihg' as const,profile:'public.name'}];
 const cached=await f.search({targets});assert.equal(cached[0]!.parts[0]!.cached,true);
 assert.deepEqual(fs.readFileSync(file),before);assert.equal(f.calls.length,1);
 assert.doesNotMatch(JSON.stringify(layerJSON('search',cached)),/synthetic/);
 assert.match(renderLayer('search',cached),/--profile public.name/);
 await f.open(['Alpha'],{targets});assert.equal(f.calls.at(-1)!.input.profile,'synthetic');
 f.pages.open=()=>[{status:'not read',reason:'unavailable'}];
 const partial=await f.open(['Beta'],{targets});assert.match(renderLayer('open',partial),/Retry:.*--profile public.name/);
 const missing=await f.open(['Alpha'],{targets:[{source:'ihg',profile:'synthetic'}],queries:[{...layerQuery,destination:'No saved query'}]});
 assert.equal(missing[0]!.profile,'public.name');assert.match(missing[0]!.failure!.message,/--profile public.name/);
 let seen=false;
 const reader={async points(input:{profile:string},context:any){
  assert.equal(input.profile,'synthetic');
  await context.connector.sessions.locked('ihg',input.profile,async(directory:string)=>assert.equal(directory,f.sessions.directory('ihg','synthetic')));
  seen=true;return {program:'Synthetic',balance:'unavailable'};
 }};
 await runLayer({command:'points',targets,queries:[]},{sessions:f.sessions,readers:()=>reader as any});
 assert.equal(seen,true);assert.equal(fs.existsSync(f.sessions.directory('ihg','public.name')),false);
});

test('neutral setup and installer resolve the stored installation before any install or browser action',async t=>{
 const sessions=store(t);sessions.ensure('hotels','old');alias(sessions,'hotels','old','public');
 const setup=await hotelConnectorSetup('public',{sessions});assert.equal(setup.installed,false);assert.match(setup.text,/--profile public/);
 assert.equal(fs.existsSync(sessions.directory('hotels','public')),false);
 const output:string[]=[];
 const result=await runConnectorCommand(['upgrade','--root',sessions.root,'--profile','public','--build','0'.repeat(64),'--worker','/unused','--worker-sha256','0'.repeat(64)],{
  io:{out:line=>output.push(line),err:line=>output.push(line),confirm:async()=>assert.fail('unexpected interaction')},
 });
 assert.equal(result,1);assert.ok(output.some(line=>line.includes(sessions.bridgeRoot('old'))));
 assert.equal(fs.existsSync(sessions.directory('hotels','public')),false);
});
