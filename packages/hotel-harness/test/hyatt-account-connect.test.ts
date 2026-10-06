import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {connectHyattAccount} from '../src/hyatt-account-connect.js';
import {establishHyattAccountBinding,hyattAccountBindingName,hyattRecoverySuppressionName,suppressHyattRecovery} from '../src/hyatt-account-state.js';
import {hyattPublicRouteName} from '../src/hyatt-public-route.js';
import {HotelError} from '../src/errors.js';
import {hyattFixture} from './fixtures/hyatt-public.js';
import type {HyattAccountRequest,HyattAccountCheckResult} from '../../browser-extension/src/hotel/hyatt-account-protocol.js';

const digest='c'.repeat(64),denied=(value:Promise<unknown>,code:HotelError['code'])=>assert.rejects(value,error=>error instanceof HotelError&&error.code===code);
function bindingFile(f:ReturnType<typeof hyattFixture>){return path.join(f.sessions.directory('hyatt','personal'),hyattAccountBindingName);}
function accountDouble(f:ReturnType<typeof hyattFixture>,result?:(request:HyattAccountRequest)=>HyattAccountCheckResult){const requests:HyattAccountRequest[]=[];f.host.checkHyatt=async request=>{f.events.push('account');requests.push(structuredClone(request));return result?.(request)??{status:'authenticated',proof:{salt:(request.action==='attach'||request.action==='manual-attach')?request.salt:request.expected.salt,identityDigest:digest}};};return requests;}

test('Hyatt attach uses one fresh salt and writes a private binding only after host close',async t=>{
 const f=hyattFixture(t);await f.route();const requests=accountDouble(f);await connectHyattAccount('personal','attach',{sessions:f.sessions,hostFactory:f.accountHostFactory});
 assert.deepEqual(f.events,['wait','account','close']);assert.equal(requests.length,1);assert.equal(requests[0]!.action,'attach');if(requests[0]!.action==='attach')assert.match(requests[0]!.salt,/^[a-f0-9]{64}$/);
 const saved=JSON.parse(fs.readFileSync(bindingFile(f),'utf8'));assert.equal(fs.statSync(bindingFile(f)).mode&0o777,0o600);assert.equal(saved.identityDigest,digest);assert.equal(saved.transport.profile,'transport');assert.doesNotMatch(JSON.stringify(saved),/member|username|accountNumber/i);
});

test('Hyatt check reuses and compares the saved proof without rewriting it',async t=>{
 const f=hyattFixture(t);await f.route();const proof={salt:'b'.repeat(64),identityDigest:digest};establishHyattAccountBinding('personal',proof,f.sessions);const before=fs.readFileSync(bindingFile(f),'utf8'),requests=accountDouble(f);
 await connectHyattAccount('personal','check',{sessions:f.sessions,hostFactory:f.accountHostFactory});assert.deepEqual(requests,[{source:'hyatt',profile:'personal',action:'check',expected:proof}]);assert.equal(fs.readFileSync(bindingFile(f),'utf8'),before);
 accountDouble(f,request=>({status:'authenticated',proof:{salt:(request.action==='attach'||request.action==='manual-attach')?request.salt:request.expected.salt,identityDigest:'d'.repeat(64)}}));await denied(connectHyattAccount('personal','check',{sessions:f.sessions,hostFactory:f.accountHostFactory}),'IDENTITY_MISMATCH');assert.equal(fs.readFileSync(bindingFile(f),'utf8'),before);
});

test('Hyatt setup attaches once, then checks an existing binding and clears stale recovery suppression',async t=>{
 const f=hyattFixture(t);await f.route();let requests=accountDouble(f);await connectHyattAccount('personal','setup',{sessions:f.sessions,hostFactory:f.accountHostFactory});assert.equal(requests[0]!.action,'attach');
 const binding=JSON.parse(fs.readFileSync(bindingFile(f),'utf8'));suppressHyattRecovery('personal',binding,f.sessions);const suppression=path.join(f.sessions.directory('hyatt','personal'),hyattRecoverySuppressionName);assert.equal(fs.existsSync(suppression),true);
 requests=accountDouble(f);await connectHyattAccount('personal','setup',{sessions:f.sessions,hostFactory:f.accountHostFactory});assert.equal(requests[0]!.action,'check');assert.equal(fs.existsSync(suppression),false);
});

test('Hyatt attach revalidates route after host close and never writes stale proof',async t=>{
 const f=hyattFixture(t);await f.route();accountDouble(f);f.host.close=async()=>{f.events.push('close');const file=path.join(f.sessions.directory('hyatt','personal'),hyattPublicRouteName),route=JSON.parse(fs.readFileSync(file,'utf8'));route.transport.profile='changed';fs.writeFileSync(file,JSON.stringify(route),{mode:0o600});};
 await denied(connectHyattAccount('personal','attach',{sessions:f.sessions,hostFactory:f.accountHostFactory}),'PROFILE_MISMATCH');assert.equal(fs.existsSync(bindingFile(f)),false);assert.equal(f.events.at(-1),'close');
});

test('Hyatt connector fails before account work when binding state or transport support is missing',async t=>{
 const f=hyattFixture(t);await f.route();accountDouble(f);await connectHyattAccount('personal','check',{sessions:f.sessions,hostFactory:f.accountHostFactory});assert.deepEqual(f.events,['wait','account','close']);fs.unlinkSync(bindingFile(f));f.events.length=0;
 delete f.host.checkHyatt;await denied(connectHyattAccount('personal','attach',{sessions:f.sessions,hostFactory:f.accountHostFactory}),'HOTEL_BROWSER_UPDATE_REQUIRED');assert.deepEqual(f.events,['wait','close']);
});
