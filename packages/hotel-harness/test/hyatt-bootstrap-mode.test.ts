import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {build} from 'esbuild';
import {hotelProtocolVersion} from '../../browser-extension/src/hotel/protocol-version.js';
import {hyattWorkerExtensionMarker} from '../../browser-extension/src/hotel/hyatt-worker-marker.js';
import {accessorArguments,accessorPlistSupported,CredentialClientError} from '../../credential-client/src/client.js';
import {recoverHotel} from '../src/recovery.js';

const plist=(capability:boolean)=>'<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.personal-assistant.keychain-accessor</string><key>PAAccessorProtocolVersion</key><integer>3</integer>'+(capability?'<key>PAHyattBootstrapRecoveryVersion</key><integer>1</integer>':'')+'</dict></plist>';

test('shared client carries the Hyatt mode only as one explicit bootstrap pair',()=>{
 assert.deepEqual(accessorArguments('recover','hyatt','p'),['recover','hyatt','p']);
 assert.deepEqual(accessorArguments('recover','hyatt','p',{hyattAccount:'bootstrap'}),['recover','hyatt','p','--hyatt-account','bootstrap']);
 assert.deepEqual(accessorArguments('status','hyatt','p',{verifyAccess:true}),['status','hyatt','p','--verify-access']);
 for(const [operation,source,options] of [
  ['recover','marriott',{hyattAccount:'bootstrap'}],['recover','delta',{hyattAccount:'bootstrap'}],['status','hyatt',{hyattAccount:'bootstrap'}],
  ['enroll','hyatt',{hyattAccount:'bootstrap'}],['recover','hyatt',{hyattAccount:'bound'}],['recover','hyatt',{verifyAccess:true}],
 ] as const)assert.throws(()=>accessorArguments(operation,source,'p',options as never),(error:unknown)=>error instanceof CredentialClientError&&error.code==='INVALID_INPUT');
});

test('Hyatt bootstrap requires the narrowly named native capability; protocol 3 is unchanged',()=>{
 assert.equal(accessorPlistSupported(plist(false)),true);
 assert.equal(accessorPlistSupported(plist(false),{hyattAccount:'bootstrap'}),false);
 assert.equal(accessorPlistSupported(plist(true),{hyattAccount:'bootstrap'}),true);
 assert.equal(accessorPlistSupported(plist(true).replace('<integer>3</integer>','<integer>4</integer>'),{hyattAccount:'bootstrap'}),false);
 assert.equal(accessorPlistSupported(plist(true).replace('<integer>1</integer></dict>','<integer>2</integer></dict>'),{hyattAccount:'bootstrap'}),false);
});

test('direct recovery rejects the Hyatt mode for any other source before credential work',async()=>{
 await assert.rejects(recoverHotel('marriott','synthetic',{hyattAccount:'bootstrap'}),{code:'INVALID_INPUT'});
 await assert.rejects(recoverHotel('hilton','synthetic',{hyattAccount:'bootstrap'}),{code:'INVALID_INPUT'});
});

test('installed capability gates refuse bootstrap before spawning and keep bound recovery compatible',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hyatt-bootstrap-mode-'));
 try{
  const support=path.join(root,'Library','Application Support','Personal Assistant');
  const accessor=path.join(support,'PersonalAssistantKeychainAccessor.app','Contents'),manifest=path.join(support,'PersonalAssistantWorker.app','Contents','Resources','worker','manifest.json');
  const directory=path.join(support,'browser-profiles','hyatt','synthetic'),log=path.join(root,'helper.log');
  fs.mkdirSync(path.join(accessor,'MacOS'),{recursive:true});fs.mkdirSync(path.dirname(manifest),{recursive:true});
  fs.writeFileSync(path.join(accessor,'MacOS','PersonalAssistantKeychainAccessor'),`#!/bin/sh\necho "$*" >> '${log}'\necho failed\nexit 1\n`,{mode:0o700});
  const outfile=path.join(root,'credentials.mjs'),entry=path.resolve('packages/hotel-harness/src/credentials.ts'),client=path.resolve('packages/credential-client/src/client.ts');
  // `direct` calls the shared credential client itself, without the harness pre-check.
  await build({stdin:{contents:`import {hotelCredentials} from ${JSON.stringify(entry)};import {callCredentialAccessor} from ${JSON.stringify(client)};
   const [operation,source,mode,direct]=process.argv.slice(2);const options=mode==='bootstrap'?{hyattAccount:'bootstrap'}:undefined;
   try{console.log(direct?await callCredentialAccessor(operation,source,'synthetic',${JSON.stringify(directory)},undefined,undefined,options):await hotelCredentials(operation,source,'synthetic',undefined,undefined,options));}catch(error){console.log(error.code);process.exitCode=1;}`,
   resolveDir:path.resolve('.'),loader:'ts'},outfile,bundle:true,platform:'node',format:'esm',logLevel:'silent',plugins:[{name:'synthetic-home',setup(b){
    b.onLoad({filter:/hotel-harness\/src\/credentials\.ts$/},()=>({contents:fs.readFileSync(entry,'utf8').replace('os.userInfo().homedir',JSON.stringify(root)),resolveDir:path.dirname(entry),loader:'ts'}));
    b.onLoad({filter:/credential-client\/src\/client\.ts$/},()=>({contents:fs.readFileSync(client,'utf8').replaceAll('os.homedir()',JSON.stringify(root)),resolveDir:path.dirname(client),loader:'ts'}));
    b.onResolve({filter:/hotel-harness\/src\/session\.js$|^\.\/session\.js$/},args=>({path:args.path,namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`export function validate(){} export class Sessions {ensure(){return ${JSON.stringify(directory)};}}`,loader:'js'}));
   }}]});
  const invoke=(capability:boolean,worker:string,operation:string,source:string,mode?:string,marker:string|null=hyattWorkerExtensionMarker,direct=false)=>{
   fs.writeFileSync(path.join(accessor,'Info.plist'),plist(capability));
   fs.writeFileSync(manifest,JSON.stringify({recovery:['hyatt'],hotelProtocol:hotelProtocolVersion,hotelHyattRecovery:worker,...(marker===null?{}:{hotelHyattExtension:marker})}));
   fs.rmSync(log,{force:true});
   const child=spawnSync(process.execPath,[outfile,operation,source,mode??'',...(direct?['direct']:[])],{encoding:'utf8',timeout:10000});
   assert.equal(child.error,undefined);assert.equal(child.stderr,'');
   return {stdout:child.stdout,helper:fs.existsSync(log)?fs.readFileSync(log,'utf8'):undefined};
  };
  // Old native accessor without the capability: actionable, no spawn.
  assert.deepEqual(invoke(false,'ordinary-extension-v3','recover','hyatt','bootstrap'),{stdout:'HYATT_BOOTSTRAP_ACCESSOR_UPDATE_REQUIRED\n',helper:undefined});
  // New native accessor with an old worker: actionable, no spawn.
  assert.deepEqual(invoke(true,'ordinary-extension-v2','recover','hyatt','bootstrap'),{stdout:'HYATT_BOOTSTRAP_WORKER_UPDATE_REQUIRED\n',helper:undefined});
  // Both capabilities: the explicit pair reaches the native accessor.
  assert.deepEqual(invoke(true,'ordinary-extension-v3','recover','hyatt','bootstrap'),{stdout:'UNEXPECTED_RESPONSE\n',helper:'recover hyatt synthetic --hyatt-account bootstrap\n'});
  // Bound (no mode) recovery is unchanged with old and new components.
  for(const [capability,worker] of [[false,'ordinary-extension-v2'],[false,'ordinary-extension-v3'],[true,'ordinary-extension-v2'],[true,'ordinary-extension-v3']] as const)
   assert.deepEqual(invoke(capability,worker,'recover','hyatt'),{stdout:'UNEXPECTED_RESPONSE\n',helper:'recover hyatt synthetic\n'});
  // A worker built for older Hyatt extension versions (missing or stale marker) is a
  // worker update before any accessor spawn, in both modes, from the harness and the
  // shared client alike; the accessor's v3 bootstrap capability is unchanged.
  for(const marker of [null,'hyatt-account-11-recovery-5-bootstrap-18']){
   assert.deepEqual(invoke(true,'ordinary-extension-v3','recover','hyatt','bootstrap',marker),{stdout:'HYATT_BOOTSTRAP_WORKER_UPDATE_REQUIRED\n',helper:undefined});
   assert.deepEqual(invoke(true,'ordinary-extension-v3','recover','hyatt',undefined,marker),{stdout:'HYATT_WORKER_UPDATE_REQUIRED\n',helper:undefined});
   for(const mode of ['bootstrap',undefined])assert.deepEqual(invoke(true,'ordinary-extension-v3','recover','hyatt',mode,marker,true),{stdout:'KEYCHAIN_WORKER_UPDATE_REQUIRED\n',helper:undefined},String(mode));
  }
  // Irrelevant modes fail validation before any installed-state read or spawn.
  assert.deepEqual(invoke(true,'ordinary-extension-v3','status','hyatt','bootstrap'),{stdout:'INVALID_INPUT\n',helper:undefined});
  assert.deepEqual(invoke(true,'ordinary-extension-v3','recover','marriott','bootstrap'),{stdout:'INVALID_INPUT\n',helper:undefined});
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
