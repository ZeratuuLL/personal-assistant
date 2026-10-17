import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import ts from 'typescript';
import * as c from '../src/hotel/connector/contract.js';
import * as s from '../src/hotel/connector/schema.js';
import {authorities, credentialRecipes, echoControls, endpoints, fidelityLimits, identityPaths, privatePairs, routeAllowed, sdkOperations, structuredAttributes} from '../src/hotel/connector/security-registry.js';
import {authorityAllows, exclusions, publicPathAllowed, validEndpointRequest, type EndpointClass} from '../src/hotel/connector/policy-schema.js';
import {readDocuments} from '../src/hotel/connector/graphql-registry.js';
import {parseReadDocument, validateReadDocument} from '../src/hotel/connector/graphql-policy.js';
import {injectionInventory} from './fixtures/hotel-connector-inventory.js';
import {wireFixtures, owner, id, salt, handle, ihgOfferInput, hiltonShopInput} from './fixtures/hotel-connector-wire.js';
const command = (method: c.Method, params = wireFixtures[method].params): c.Command => ({protocol:1,requestId:id,owner,method,deadline:1000000,params});
const context = (method: c.Method): c.ValidationContext => ({capabilities:c.connectorCapabilities,provider:wireFixtures[method].provider,now:10000,operationDeadline:1000000,owner,lane:c.methods[method].lane,lease:c.methods[method].lease});
const reply = (method: c.Method, result = wireFixtures[method].result) => ({protocol:1,requestId:id,owner,method,ok:true as const,result});
const capture = {projection:{publicPaths:[],privatePaths:[],maxEntries:0,maxTextLength:8192},identities:[],facts:[],salt,result:handle('private-result') as c.Handle,observation:wireFixtures['private.prove'].result};

test('G1: every fixed primitive has strict inputs, outputs, errors, capability and deadline/cancellation policy', () => {
    assert.deepEqual(Object.keys(wireFixtures).sort(),Object.keys(c.methods).sort());
    assert.deepEqual(Object.keys(c.inputSchemas).sort(),Object.keys(c.outputSchemas).sort());
    for (const method of Object.keys(wireFixtures) as c.Method[]) {
        const req=command(method), ctx=context(method), fixture=wireFixtures[method];
        assert.equal(c.validateCommand(req,ctx).ok,true,method);
        assert.equal(c.validReply(reply(method)),true,method);
        assert.equal(c.replyMatchesCommand(reply(method),req,capture),true,method);
        assert.ok(c.methods[method].defaultTimeoutMs<=c.methods[method].maxTimeoutMs);
        assert.ok(c.methods[method].maxOutputBytes<=c.bounds.outboundBytes);
        assert.deepEqual(c.methods[method].errors,c.errorCodes);
        assert.ok(['stop-read','settle-resources','effect-unknown-after-dispatch'].includes(c.methods[method].cancellation));
        assert.equal(c.inputSchemas[method].check({...fixture.params as object,code:'() => document.cookie'}),false,method);
        assert.equal(c.outputSchemas[method].check({...fixture.result as object,raw:'private value'}),false,method);
        assert.equal(c.validateCommand({...req,params:null},ctx).ok,false,method);
        assert.equal(c.validateCommand({...req,unexpected:true},ctx).ok,false,method);
        assert.deepEqual(c.validateCommand(req,{...ctx,capabilities:[]}),{ok:false,code:'update-required'},method);
        assert.deepEqual(c.validateCommand({...req,deadline:ctx.now},ctx),{ok:false,code:method==='credentials.submit'?'invalid-input':'timeout'},method);
        assert.equal(c.validateCommand({...req,timeoutMs:c.maxTimeoutMs(method,ctx.capabilities)+1},ctx).ok,false,method);
        const error={...reply(method),ok:false,result:undefined,error:{code:'internal-error'}};
        delete (error as any).result;
        assert.equal(c.validReply(error),true);
        assert.equal(c.validReply({...error,error:{code:'internal-error',message:'cookie=secret'}}),false);
        assert.equal(c.validReply({...error,error:{code:'raw provider exception'}}),false);
        assert.equal(c.replyMatchesCommand({...reply(method),requestId:'9'.repeat(32)},req,capture),false);
    }
    for (const forbidden of ['execute','evaluate','call','keys','select','submit','form.submit','cookie.read','storage.read','navigate-anywhere']) assert.equal(forbidden in c.methods,false);
});

test('2.7.1: a document-changed error may carry only the closed, value-free refusal diagnostic', async () => {
    const {ConnectorError, fixedFailure} = await import('../src/hotel/connector/transport/wire.js');
    const req = command('sdk.read'), base = {protocol: 1, requestId: id, owner, method: 'sdk.read', ok: false as const};
    const error = (value: unknown) => ({...base, error: value});
    const full = {refusalClass: 'added-key', addedUnregisteredOnly: true, registeredSame: true};
    // Valid: any non-empty subset of the closed fields, on document-changed only; absent fields stay absent.
    for (const diagnostic of [full, {refusalClass: 'removed-key', addedUnregisteredOnly: false, registeredSame: true}, {refusalClass: 'malformed', addedUnregisteredOnly: false, registeredSame: false}, {refusalClass: 'changed-value'}, {registeredSame: false}]) {
        assert.equal(c.validReply(error({code: 'document-changed', diagnostic})), true, JSON.stringify(diagnostic));
        assert.equal(c.replyMatchesCommand(error({code: 'document-changed', diagnostic}), req), true);
        assert.deepEqual(c.refusalDiagnostic('document-changed', diagnostic), diagnostic);
        assert.deepEqual(new ConnectorError('document-changed', diagnostic).diagnostic, diagnostic);
    }
    // The pre-2.7.1 shape stays valid (an installed connector that sends no diagnostic).
    assert.equal(c.validReply(error({code: 'document-changed'})), true);
    // Refused: unknown fields and canaries, other codes, open values, wrong types, empty and contradictory facts.
    const canary = 'https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=CANARY';
    for (const [code, diagnostic] of [['document-changed', {...full, url: canary}], ['document-changed', {...full, key: 'qSrt'}], ['document-changed', {...full, refusalClass: canary}],
        ['document-changed', {refusalClass: 'qSrt'}], ['document-changed', {...full, addedUnregisteredOnly: 'true'}], ['document-changed', {...full, registeredSame: 1}], ['document-changed', {}],
        ['document-changed', {refusalClass: 'added-key', addedUnregisteredOnly: true, registeredSame: false}], ['document-changed', {refusalClass: 'added-key', addedUnregisteredOnly: true}],
        ['document-changed', null], ['document-changed', [full]], ['document-changed', 'added-key'], ['unauthorized-origin', full], ['internal-error', full]] as const) {
        assert.equal(c.validReply(error({code, diagnostic})), false, JSON.stringify([code, diagnostic]));
        assert.equal(c.replyMatchesCommand(error({code, diagnostic}), req), false);
        assert.equal(c.refusalDiagnostic(code, diagnostic), undefined);
        const fixed = new ConnectorError(code as c.ErrorCode, diagnostic);
        assert.equal(fixed.diagnostic, undefined);
        assert.deepEqual(fixedFailure(fixed), {code});
    }
    assert.equal(c.validReply(error({code: 'document-changed', diagnostic: full, message: canary})), false);
    // Export revalidates even an error whose diagnostic was replaced after construction.
    const tampered = new ConnectorError('document-changed', full);
    Object.defineProperty(tampered, 'diagnostic', {value: {...full, url: canary}});
    assert.deepEqual(fixedFailure(tampered), {code: 'document-changed'});
    assert.deepEqual(fixedFailure(new ConnectorError('document-changed', full)), {code: 'document-changed', diagnostic: full});
    assert.deepEqual(fixedFailure(Object.assign(new Error('document-changed'), {code: 'document-changed', diagnostic: full})), {code: 'internal-error'});
});

test('2.7.1 compatibility: the error diagnostic reaches only a client that opted in; frozen 4068c26 readers keep working both ways', async () => {
    const {ConnectorError} = await import('../src/hotel/connector/transport/wire.js');
    const {peerFailure, replyForPeer} = await import('../src/hotel/connector/transport/session.js');
    const {frozenBaseContract} = await import('./fixtures/frozen-contract.js');
    // The frozen base contract (before 2.7.1), bundled in memory against today's registry modules.
    const base = await frozenBaseContract();
    const capabilities = ['hotels.sdk.read.v1'];
    const connector = {release: '1.0.0', build: 'c'.repeat(64), protocol: c.connectorProtocol, capabilities, registryVersion: 1 as const};
    const baseHello = {clientId: owner.clientId, logicVersion: '1.0.0', protocols: [{major: 1, minMinor: 0, maxMinor: 0}], requiredCapabilities: capabilities};
    const newHello = {...baseHello, protocols: [{major: 1, minMinor: 0, maxMinor: c.refusalDiagnosticMinor}]};
    assert.deepEqual(c.connectorProtocol, {major: 1, minor: 0}, 'the connector still advertises 1.0');
    const req = command('sdk.read'), diagnostic = {refusalClass: 'added-key', addedUnregisteredOnly: true, registeredSame: true} as const;
    const reply = (peer: {refusalDiagnostic?: boolean}) => ({protocol: 1, requestId: id, owner, method: 'sdk.read', ok: false as const, error: peerFailure(peer, new ConnectorError('document-changed', diagnostic))});
    // Base client <-> new connector: negotiates 1.0, has not opted in, receives the code-only error it accepts.
    assert.deepEqual(base.negotiate(baseHello, connector), {ok: true, protocol: {major: 1, minor: 0}});
    assert.equal(c.acceptsRefusalDiagnostic(baseHello), false);
    const toBase = reply({refusalDiagnostic: c.acceptsRefusalDiagnostic(baseHello)});
    assert.deepEqual(toBase.error, {code: 'document-changed'});
    assert.equal(base.replyMatchesCommand(toBase, req), true);
    // (Why the gate exists: the base reader refuses a diagnostic-bearing error.)
    assert.equal(base.replyMatchesCommand(reply({refusalDiagnostic: true}), req), false);
    // New client <-> base connector: the opt-in hello is a valid base hello, negotiates 1.0, and the base connector's code-only error is accepted.
    assert.equal(base.clientHelloSchema.check(newHello), true);
    assert.deepEqual(base.negotiate(newHello, connector), {ok: true, protocol: {major: 1, minor: 0}});
    const fromBase = {protocol: 1, requestId: id, owner, method: 'sdk.read', ok: false as const, error: {code: 'document-changed'}};
    assert.equal(base.replyMatchesCommand(fromBase, req), true);
    assert.equal(c.replyMatchesCommand(fromBase, req), true);
    assert.equal(new ConnectorError('document-changed', (fromBase.error as any).diagnostic).diagnostic, undefined);
    // New <-> new: opted in, so the closed diagnostic crosses.
    assert.deepEqual(c.negotiate(newHello, connector), {ok: true, protocol: {major: 1, minor: 0}});
    assert.equal(c.acceptsRefusalDiagnostic(newHello), true);
    const toNew = reply({refusalDiagnostic: c.acceptsRefusalDiagnostic(newHello)});
    assert.deepEqual(toNew.error, {code: 'document-changed', diagnostic});
    assert.equal(c.replyMatchesCommand(toNew, req), true);
    // The opt-in is a closed reading of the hello: invalid hellos, other majors and ranges without minor 1 do not opt in.
    for (const hello of [{...newHello, protocols: [{major: 2, minMinor: 0, maxMinor: 1}]}, {...newHello, protocols: [{major: 1, minMinor: 2, maxMinor: 3}]}, {...newHello, extra: true}, null, 'hello'])
        assert.equal(c.acceptsRefusalDiagnostic(hello), false, JSON.stringify(hello));
    // Peer-gated export: only refusalDiagnostic === true carries it; codes and other errors are unchanged.
    for (const peer of [{}, {refusalDiagnostic: false}, {refusalDiagnostic: 'true' as never}]) assert.deepEqual(peerFailure(peer, new ConnectorError('document-changed', diagnostic)), {code: 'document-changed'});
    assert.deepEqual(peerFailure({refusalDiagnostic: true}, new ConnectorError('timeout')), {code: 'timeout'});
    assert.deepEqual(peerFailure({refusalDiagnostic: true}, new Error('raw https://www.ihg.com/')), {code: 'internal-error'});
    // The delivery boundary strips per receiver and never mutates the shared reply.
    const shared = reply({refusalDiagnostic: true}) as unknown as c.Reply;
    assert.deepEqual((replyForPeer({refusalDiagnostic: false}, shared) as any).error, {code: 'document-changed'});
    assert.deepEqual((shared as any).error, {code: 'document-changed', diagnostic});
    assert.equal(replyForPeer({refusalDiagnostic: true}, shared), shared);
});

test('private.release: one owned result, a local resource operation with strict schemas and its own capability', () => {
    const policy=c.methods['private.release'];
    assert.equal(policy.capability,'hotels.private.release.v1');
    assert.ok(c.connectorCapabilities.includes('hotels.private.release.v1'));
    assert.deepEqual([policy.cancellation,policy.lane,policy.lease,policy.defaultTimeoutMs,policy.maxTimeoutMs,policy.maxOutputBytes],['settle-resources','ordinary','site-sequence',2500,10000,16384]);
    for (const params of [{},{result:handle('document')},{result:[handle('private-result')]},{result:handle('private-result'),document:handle('document')},{results:[handle('private-result')]}])
        assert.equal(c.inputSchemas['private.release'].check(params),false,JSON.stringify(params));
    for (const result of [{},{acknowledged:false},{acknowledged:true,released:1},{acknowledged:'true'}]) assert.equal(c.outputSchemas['private.release'].check(result),false,JSON.stringify(result));
    assert.deepEqual(c.validateCommand(command('private.release'),{...context('private.release'),capabilities:c.connectorCapabilities.filter(v=>v!=='hotels.private.release.v1')}),{ok:false,code:'update-required'});
    const hello={clientId:owner.clientId,logicVersion:'1.0.0',protocols:[{major:1,minMinor:0,maxMinor:0}],requiredCapabilities:['hotels.private.release.v1']};
    const older={release:'1.0.0',build:'b'.repeat(64),protocol:{major:1,minor:0},capabilities:c.connectorCapabilities.filter(v=>v!=='hotels.private.release.v1'),registryVersion:1};
    assert.deepEqual(c.negotiate(hello,older),{ok:false,code:'update-required'},'an older connector is never a silent fallback');
});

test('G1: two independent CLI logic versions negotiate the identical connector artifact without installation', () => {
    const artifact={release:'1.0.0',build:'b'.repeat(64),protocol:{major:1,minor:0},capabilities:c.connectorCapabilities,registryVersion:1};
    const bytes=JSON.stringify(artifact);
    const hello={clientId:owner.clientId,logicVersion:'1.0.0',protocols:[{major:1,minMinor:0,maxMinor:0}],requiredCapabilities:['hotels.fetch.read.v1','hotels.sdk.read.v1']};
    for (const logicVersion of ['1.0.0','2.7.3']) assert.deepEqual(c.negotiate({...hello,logicVersion},artifact),{ok:true,protocol:{major:1,minor:0}});
    for (const protocols of [[{major:2,minMinor:0,maxMinor:0}],[{major:1,minMinor:1,maxMinor:2}]]) assert.deepEqual(c.negotiate({...hello,protocols},artifact),{ok:false,code:'update-required'});
    assert.deepEqual(c.negotiate({...hello,requiredCapabilities:['hotels.unavailable.v1']},artifact),{ok:false,code:'update-required'});
    assert.deepEqual(c.negotiate({...hello,protocols:[{major:1,minMinor:3,maxMinor:1}]},artifact),{ok:false,code:'invalid-input'});
    assert.deepEqual(c.negotiate({...hello,install:true},artifact),{ok:false,code:'invalid-input'});
    assert.equal(JSON.stringify(artifact),bytes);
});

test('operation/epoch/document ownership survives sockets but never crosses checkouts or replaced nodes', () => {
    const reference=handle('node') as c.Handle, binding:c.HandleBinding={handle:reference,owner,provider:'marriott',tab:'tab-a',document:'document-a',connected:true,quarantined:false};
    assert.equal(c.ownsHandle(owner,reference,binding,'document-a'),true);
    for (const key of ['clientId','operationId','epoch'] as const) assert.equal(c.ownsHandle({...owner,[key]:'f'.repeat(32)},reference,binding,'document-a'),false);
    assert.equal(c.ownsHandle(owner,reference,binding,'document-b'),false);
    assert.equal(c.ownsHandle(owner,reference,{...binding,connected:false},'document-a'),false);
    assert.equal(c.ownsHandle(owner,reference,{...binding,quarantined:true},'document-a'),false);
    assert.equal(c.ownsHandle(owner,{...reference,kind:'tab'},binding),false);
    assert.deepEqual(c.validateCommand(command('document.probe'),{...context('document.probe'),owner:{...owner,clientId:'f'.repeat(32)}}),{ok:false,code:'ownership-mismatch'});
    assert.equal(c.actionDisposition('new',false),'execute');
    assert.equal(c.actionDisposition('new',true),'cancelled');
    assert.equal(c.actionDisposition('completed',true),'return-recorded');
    for (const state of ['dispatched','lost'] as const) for (const cancelled of [true,false]) assert.equal(c.actionDisposition(state,cancelled),'effect-unknown');
});

test('deadlines never renew on nested cleanup or human progress; defaults remain inside frozen bounds', () => {
    assert.equal(c.resolveDeadline('tab.close',100,9000,10000),9000);
    assert.equal(c.resolveDeadline('tab.close',8000,9000,10000),9000);
    assert.equal(c.resolveDeadline('tab.close',9000,9000,10000),null);
    assert.equal(c.resolveDeadline('public.click',100,10000,20000,0),null);
    assert.equal(c.resolveLimits(command('document.extract')).maxNodes,12000);
    assert.equal(c.resolveLimits(command('document.extract')).maxDomBytes,512*1024);
    assert.equal(c.resolveLimits(command('document.wait')).pollMs,250);
    assert.equal(c.validateCommand(command('human.wait',{tab:handle('tab'),purpose:'price-rendering'}),context('human.wait')).ok,false);
    for (const durationMs of [899999,900000,900001]) assert.equal(c.validateCommand(command('human.wait',{tab:handle('tab'),purpose:'sign-in',durationMs}),context('human.wait')).ok,durationMs<=900000);
    assert.equal(c.bounds.ordinarySlots,8);assert.equal(c.bounds.reservedCredentialSlots,1);
    assert.equal(c.bounds.activeSequencesPerSite,1);
});

test('byte budgets include UTF-8 and envelopes at the boundary; retained private results share the operation cap', () => {
    const req=command('operation.state',{padding:''});
    const padding=c.bounds.commandBytes-s.jsonBytes(req);
    for (const delta of [-1,0,1]) assert.equal(c.commandSchema.check({...req,params:{padding:'x'.repeat(padding+delta)}}),delta<=0);
    assert.equal(c.commandSchema.check({...req,params:{padding:'é'.repeat(padding)}}),false);
    const msg=reply('operation.state',{padding:''}), outgoing=c.bounds.outboundBytes-s.jsonBytes(msg);
    for (const delta of [-1,0,1]) assert.equal(c.replySchema.check({...msg,result:{padding:'x'.repeat(outgoing+delta)}}),delta<=0);
    assert.equal(c.replySchema.check({...msg,result:{padding:'x'.repeat(c.bounds.ihgOffersMaxBytes)}}),false,'4 MiB body is not a 4 MiB envelope');
    for (const delta of [-1,0,1]) assert.equal(c.bufferedWithinLimit(1024,4*1024*1024,c.bounds.operationBufferedBytes-1024-4*1024*1024+delta),delta<=0);
    assert.equal(c.bufferedWithinLimit(-1,0,0),false);
    assert.equal(c.bufferedWithinLimit(0,0,NaN),false);
    assert.equal(c.resultEvidenceValid({complete:true,limit:'bytes'}),false);
    assert.equal(c.resultEvidenceValid({complete:false,limit:'bytes'}),true);
});

test('DOM and fetch size extensions require negotiation and cannot exceed authority-specific maxima', () => {
    for (const maxNodes of [11999,12000,12001,23999,24000,24001]) {
        const req=command('document.extract',{...wireFixtures['document.extract'].params as object,maxNodes});
        assert.equal(c.validateCommand(req,context(req.method)).ok,maxNodes<=24000);
        const base={...context(req.method),capabilities:c.connectorCapabilities.filter(c=>c!=='hotels.dom-24000.v1')};
        assert.equal(c.validateCommand(req,base).ok,maxNodes<=12000);
    }
    for (const maxBodyBytes of [2*1024*1024-1,2*1024*1024,2*1024*1024+1,4*1024*1024,4*1024*1024+1]) {
        const req=command('fetch.read',{document:handle('document'),salt,endpoint:'ihg.offers',input:ihgOfferInput,maxBodyBytes}),ctx={...context('fetch.read'),provider:'ihg' as const};
        assert.equal(c.validateCommand(req,ctx).ok,maxBodyBytes<=4*1024*1024);
        assert.equal(c.validateCommand(req,{...ctx,capabilities:ctx.capabilities.filter(c=>c!=='hotels.ihg-offers-4m.v1')}).ok,maxBodyBytes<=2*1024*1024);
    }
    const oversized=command('fetch.read',{document:handle('document'),salt,endpoint:'marriott.session',input:{},maxBodyBytes:65537});
    assert.equal(c.validateCommand(oversized,context('fetch.read')).ok,false);
    assert.equal(c.validateCommand(command('fetch.read',{document:handle('document'),salt,endpoint:'hilton.login-observer',input:{}}),{...context('fetch.read'),provider:'hilton'}).ok,false);
});

test('registered GraphQL validates underlying fields, aliases, fragments, arguments and variable types', () => {
    for (const source of Object.values(readDocuments)) assert.ok(validateReadDocument(source,source));
    const policy=readDocuments['hilton.guest'];
    const supported='query guest($guestId: BigInt!, $language: String!) { alias: guest(guestId: $guestId, language: $language) { ...GuestFields } } fragment GuestFields on Guest { guestId hhonors { member: hhonorsNumber } }';
    const result=validateReadDocument(supported,policy);
    assert.ok(result); assert.ok(result.fields.some(f=>f.path==='guest.hhonors.hhonorsNumber'&&f.responsePath==='alias.hhonors.member'));
    for (const source of [
        policy.replace('query guest','mutation guest'),policy.replace('query guest','subscription guest'),
        policy.replace('guestId hhonors','safe: __schema hhonors'),policy.replace('hhonorsNumber','safe: password'),
        supported.replace('hhonorsNumber','token'),supported.replace('...GuestFields','...Missing'),
        supported.replace('guestId hhonors','...GuestFields guestId hhonors'),
        policy+' query other { guestId }',policy+' fragment Unused on Guest { password }',
        policy.replace('BigInt!','String!'),policy.replace('guestId: $guestId','guestId: 123456789'),
        policy.replace('hhonorsNumber','hhonorsNumber @unknown'),policy.replace('hhonorsNumber','__type'),
        policy.replace('hhonorsNumber','hhonorsNumber(value: $unknown)'),
    ]) assert.equal(validateReadDocument(source,policy),null,source);
    assert.equal(parseReadDocument('query x {'+'x {'.repeat(40)+'id'+'}'.repeat(41)),null);
    assert.equal(parseReadDocument('query x { '+('a '.repeat(8193))+' }'),null);
    assert.equal(parseReadDocument('query x { a }\u0000'),null);
    assert.equal(validateReadDocument(policy.replace('guestId hhonors','same: guestId same: hhonors'),policy),null);
});

test('endpoint classes enforce origin, exact method, credential mode, no redirect, and fixed public inputs', () => {
    const rule=endpoints['ihg.destinations'];
    const req={pageOrigin:'https://www.ihg.com',url:'https://apis.ihg.com/locations/v1/destinations?destination=Miami&chainCode=6c',method:'GET',credentials:'omit',redirect:'error',input:{destination:'Miami',chainCode:'6c'}};
    assert.equal(validEndpointRequest(rule,req),true);
    for (const change of [{pageOrigin:'https://evil.test'},{method:'POST'},{credentials:'include'},{redirect:'follow'},{url:req.url+'&token=secret'},{url:req.url+'&destination=Paris'},{url:req.url.replace('apis.ihg.com','apis.ihg.com.evil.test')},{url:req.url.replace('destinations','destinations/../accounts')},{url:req.url+'#fragment'},{input:{...req.input,apiKey:'secret'}}]) assert.equal(validEndpointRequest(rule,{...req,...change}),false);
    for (const [key,rule] of Object.entries(endpoints)) {
        assert.equal(rule.redirect,'error',key);assert.equal(rule.cache,'no-store',key);
        assert.ok(rule.defaultBodyBytes<=rule.maxBodyBytes);assert.ok(rule.maxBodyBytes<=4*1024*1024);
        assert.equal((rule as EndpointClass).input.check({suppliedCode:'document.cookie'}),false,key);
    }
    assert.equal(endpoints['ihg.redirect'].credentials,'omit');
    assert.equal(endpoints['ihg.offers'].credentials,'include');
    assert.equal(endpoints['hilton.rooms'].credentials,'same-origin');
    for (const endpoint of ['hilton.availability','hilton.rooms','hilton.payment'] as const) {
        assert.equal(endpoints[endpoint].input.check(hiltonShopInput),true);
        assert.equal(endpoints[endpoint].input.check({...hiltonShopInput,guestId:'123456'}),false);
        assert.equal(endpoints[endpoint].input.check({...hiltonShopInput,cacheId:'secret'}),false);
    }
    assert.equal(routeAllowed('marriott.rooms','https://www.marriott.com/reservation/rateListMenu.mi?propertyCode=MIAJW'),true);
    assert.equal(routeAllowed('marriott.rooms','https://www.marriott.com/reservation/guestInfo.mi'),false);
    assert.equal(routeAllowed('marriott.home','https://www.marriott.com/?token=secret'),false);
});

test('public authority always requires positive context and all exclusions; CLI selectors only narrow', () => {
    for (const [id,rule] of Object.entries(authorities)) {
        assert.ok(rule.predicates.length>=4,id);assert.deepEqual(rule.exclusions,exclusions,id);
        const positive=Object.fromEntries(rule.predicates.map(p=>[p,true])),negative=Object.fromEntries(exclusions.map(p=>[p,false]));
        const intent=[...rule.reads,...rule.actions][0]!;
        assert.equal(authorityAllows(rule,positive,negative,intent),true,id);
        assert.equal(authorityAllows(rule,{},negative,intent),false,id);
        assert.equal(authorityAllows(rule,positive,{},intent),false,id);
        for (const p of rule.predicates) assert.equal(authorityAllows(rule,{...positive,[p]:false},negative,intent),false);
        for (const p of exclusions) assert.equal(authorityAllows(rule,positive,{...negative,[p]:true},intent),false);
    }
    for (const authority of ['marriott.room-rates','marriott.catalog','marriott.query-echo']) assert.equal(c.validateCommand(command('public.click',{document:handle('document'),node:handle('node'),authority,actionId:id,guards:[]}),context('public.click')).ok,false);
    assert.equal(c.validateCommand(command('public.fill',{document:handle('document'),node:handle('node'),authority:'marriott.destination',actionId:id,guards:[],value:'Miami',events:['change']}),context('public.fill')).ok,false,'fixed setter/input behavior cannot be weakened');
    assert.equal(authorities['marriott.destination'].fill,'native-setter-input-focus-once');
    for (const echo of Object.values(echoControls)) assert.equal(echo.authority,'marriott.query-echo');
    assert.ok(authorities['marriott.query-echo'].predicates.includes('untouched-in-document'));
});

test('private projections, raw account values, arbitrary SDK paths and source/sink substitutions fail closed', () => {
    assert.deepEqual(identityPaths['hilton.member-sdk'].paths,['guest.hhonors.hhonorsNumber']);
    assert.ok(identityPaths['hilton.guest'].paths.includes('data.guest.guestId'));
    assert.deepEqual(identityPaths['marriott.consumer'].paths,['data.consumerID','cacheData.data.consumerID']);
    assert.equal(publicPathAllowed(endpoints['marriott.session'].projection,['data','consumerID']),false);
    assert.deepEqual(identityPaths['marriott.member'].paths,['memberNumber']);
    assert.deepEqual(endpoints['marriott.identity'].identities,['marriott.member']);
    assert.deepEqual(endpoints['marriott.identity'].projection.privatePaths,['memberNumber']);
    assert.equal(publicPathAllowed(endpoints['marriott.identity'].projection,['memberNumber']),false);
    assert.equal(publicPathAllowed(endpoints['hilton.guest'].projection,['data','guest','hhonors','hhonorsNumber']),false);
    assert.equal(publicPathAllowed(endpoints['ihg.offers'].projection,['hotels',0,'propertyCurrency']),true);
    assert.equal(publicPathAllowed(endpoints['ihg.offers'].projection,['hotels','private','propertyCurrency']),false);
    assert.equal(publicPathAllowed(endpoints['ihg.offers'].projection,['hotels',0,'memberId']),false);
    assert.equal(c.validateCommand(command('sdk.read',{document:handle('document'),salt,operation:'gigya.accounts.login'}),context('sdk.read')).ok,false);
    assert.equal(c.validateCommand(command('sdk.read',{document:handle('document'),salt,operation:'ihg.account',path:'accounts.getAccountInfo',args:[]}),context('sdk.read')).ok,false);
    const request=command('fetch.read',{document:handle('document'),salt,endpoint:'marriott.session',input:{}});
    const observation={...wireFixtures['fetch.read'].result as object,identities:[{id:'marriott.consumer',digest:salt,shape:'valid'}]};
    assert.equal(c.replyMatchesCommand(reply('fetch.read',observation),request),true);
    assert.equal(c.replyMatchesCommand(reply('fetch.read',{...observation,public:[{path:['data','consumerID'],value:'raw-account-123'}]}),request),false);
    assert.equal(c.replyMatchesCommand(reply('fetch.read',{...observation,facts:[{id:'arbitrary-secret',value:'success'}]}),request),false);
    assert.equal(c.validateCommand(command('fetch.read',{document:handle('document'),salt,endpoint:'marriott.identity',input:{},privateInputs:[{pair:'ihg.search-context',result:handle('private-result'),indices:[0]}]}),context('fetch.read')).ok,false);
    for (const pair of Object.values(privatePairs)) {assert.ok(pair.source.maxBytes<=16384);assert.ok(pair.source.paths.length>0);assert.ok(pair.sink.endpoint in endpoints);}
    assert.equal(c.replyMatchesCommand(reply('private.prove'),command('private.prove')),false,'proof requires a captured result, never a refetch');
    assert.equal(c.replyMatchesCommand(reply('private.prove'),command('private.prove'),capture),true);
    assert.equal(c.replyMatchesCommand(reply('private.prove',{...wireFixtures['private.prove'].result as object,capturedAt:10002}),command('private.prove'),capture),false);
});

test('credential channel remains correlation-only, exclusive, expired submissions rejected, and receipts cannot authenticate', () => {
    const req=command('credentials.submit'),ctx=context(req.method);
    assert.equal(c.validateCommand(req,{...ctx,lane:'ordinary'}).ok,false);
    assert.equal(c.validateCommand(req,{...ctx,lease:'site-sequence'}).ok,false);
    assert.equal(c.validateCommand({...req,params:{...req.params as object,credential:{username:'x',password:'y'}}},ctx).ok,false);
    assert.equal(c.validateCommand({...req,params:{...req.params as object,expiresAt:ctx.now}},ctx).ok,false);
    assert.equal(c.validReply(reply('credentials.submit',{authenticated:true})),false);
    assert.equal(credentialRecipes.hilton.id,'hilton.combined');
    assert.deepEqual(credentialRecipes.ihg.alternatives,['gigya.accounts.login']);
    assert.equal(credentialRecipes.marriott.enableWaitMs,1500);
    assert.equal(fidelityLimits.hiltonPriceRequestsPerProperty,60);
});

test('every provider injection is mapped to fixed primitives and registered authority; changed bodies require matrix review', () => {
    const base=path.resolve('packages/browser-extension/src/hotel/providers');
    const functions=new Map<string,{file:string;body:string}>(),injected=new Set<string>();
    for (const file of fs.readdirSync(base,{recursive:true}).map(String).filter(p=>p.endsWith('.ts'))) {
        const source=ts.createSourceFile(file,fs.readFileSync(path.join(base,file),'utf8'),ts.ScriptTarget.Latest,true);
        const visit=(n:ts.Node) => {
            if (ts.isFunctionDeclaration(n)&&n.body&&n.name) functions.set(n.name.text,{file,body:n.getText(source)});
            if (ts.isPropertyAssignment(n)&&n.name.getText(source)==='func') {
                const name=n.initializer.getText(source);injected.add(name);
                if (!ts.isIdentifier(n.initializer)) functions.set(name,{file,body:name});
            }
            ts.forEachChild(n,visit);
        };visit(source);
    }
    assert.deepEqual([...injected].sort(),injectionInventory.map(row=>row.function).sort());
    assert.equal(injectionInventory.length,28);
    const known=new Set(['probe',...Object.keys(authorities),...Object.keys(endpoints),...Object.keys(sdkOperations),...Object.keys(identityPaths),...Object.keys(privatePairs),...Object.keys(structuredAttributes),...Object.values(credentialRecipes).map(v=>v.id)]);
    for (const row of injectionInventory) {
        const found=functions.get(row.function);assert.ok(found,row.function);assert.equal(found.file,row.file);
        assert.equal(createHash('sha256').update(found.body).digest('hex'),row.sourceDigest,row.function+' changed: re-review the migration/authority mapping');
        assert.ok(row.primitives.length);for (const method of row.primitives) assert.ok(method in c.methods);
        assert.ok(row.authority.length);for (const rule of row.authority) assert.ok(known.has(rule),rule);
        assert.ok(row.interpretation.length>40);
    }
    assert.deepEqual(['hilton','ihg','marriott'].map(provider=>injectionInventory.filter(row=>row.provider===provider).length),[12,6,10]);
});

test('connector contract modules have only pure dependencies and cannot install or dispatch the 0.3 extension', () => {
    const base=path.resolve('packages/browser-extension/src/hotel/connector');
    // C1a: assemblers may import their registry/ modules; registry modules import only sibling or parent pure modules.
    for (const file of [...fs.readdirSync(base),...fs.readdirSync(path.join(base,'registry')).map(p=>'registry/'+p)].filter(p=>p.endsWith('.ts'))) {
        const text=fs.readFileSync(path.join(base,file),'utf8'),source=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true);
        for (const statement of source.statements) if (ts.isImportDeclaration(statement)||ts.isExportDeclaration(statement)&&statement.moduleSpecifier) assert.match((statement.moduleSpecifier as ts.StringLiteral).text,file.startsWith('registry/')?/^\.\.?\/[a-z-]+\.js$/:/^\.\/(?:registry\/)?[a-z-]+\.js$/);
        const visit=(node:ts.Node) => {if(ts.isCallExpression(node)) assert.ok(!['fetch','eval','setTimeout','setInterval','executeScript','install'].includes(node.expression.getText(source)),file);ts.forEachChild(node,visit)};visit(source);
    }
    assert.doesNotMatch(fs.readFileSync('packages/browser-extension/src/hotel/worker.ts','utf8'),/connector\/contract/);
});

test('structural evidence preserves absent/null/empty arrays without exporting arbitrary response keys', () => {
    const req=command('fetch.read',{document:handle('document'),salt,endpoint:'hilton.availability',input:{...hiltonShopInput,currentlySelectedRoomTypeCode:null,currentlySelectedRatePlanCode:null,roomTypeSortInput:[]}});
    const base={...wireFixtures['fetch.read'].result as object,identities:[{id:'hilton.metadata',digest:salt,shape:'valid'}],structure:[{path:['data','hotel','shopAvail','roomTypes'],kind:'array',length:0}]};
    assert.equal(c.replyMatchesCommand(reply('fetch.read',base),req),true);
    assert.equal(c.replyMatchesCommand(reply('fetch.read',{...base,structure:[{path:['data','hotel','shopAvail','roomTypes'],kind:'absent'}]}),req),true);
    assert.equal(c.replyMatchesCommand(reply('fetch.read',{...base,structure:[{path:['data','account','secret'],kind:'string'}]}),req),false);
    assert.equal(c.replyMatchesCommand(reply('fetch.read',{...base,structure:[{path:['data','hotel','shopAvail','roomTypes'],kind:'absent',length:10}]}),req),false);
});

test('registered structured attributes and atomic click observations stay within their public authority', () => {
    const req=command('document.extract',{document:handle('document'),authority:'marriott.catalog',selectors:['.property-card'],fields:['node'],structured:'marriott.property'});
    const base={document:handle('document'),visitedNodes:40,complete:true,limit:null,rows:[{node:handle('node'),structured:{id:'marriott.property',cells:[{path:['hotelName'],value:'Sample hotel'}],facts:[{id:'property.exact-keys',value:'true'}]}}]};
    assert.equal(c.replyMatchesCommand(reply('document.extract',base),req),true);
    assert.equal(c.replyMatchesCommand(reply('document.extract',{...base,rows:[{structured:{...base.rows[0]!.structured,cells:[{path:['memberId'],value:'123456789'}]}}]}),req),false);
    assert.equal(c.replyMatchesCommand(reply('document.extract',{...base,rows:[{attributes:[{name:'data-property',value:'{"token":"secret"}'}]}]}),req),false);
    const click=command('public.click',{...wireFixtures['public.click'].params as object,observe:{root:handle('node'),authority:'marriott.room-rates',selectors:['h3'],waitMs:8000}});
    const dom={document:handle('document'),visitedNodes:40,rows:[{text:'Room rates',node:handle('node')}],complete:true,limit:null};
    const action={...wireFixtures['public.click'].result as object,observation:{before:dom,after:dom}};
    assert.equal(c.validateCommand(click,context('public.click')).ok,true);
    assert.equal(c.replyMatchesCommand(reply('public.click',action),click),true);
    assert.equal(c.replyMatchesCommand(reply('public.click',action),command('public.click')),false);
});

test('all authority predicates have concrete connector-owned semantics and room read reacquisition cannot repeat an action', async () => {
    const {positiveContextPredicates,mandatoryExclusionDefinitions,readReacquisition}=await import('../src/hotel/connector/security-registry.js');
    for(const rule of Object.values(authorities)) for(const predicate of rule.predicates) assert.ok(positiveContextPredicates[predicate],predicate);
    assert.deepEqual(Object.keys(mandatoryExclusionDefinitions).sort(),[...exclusions].sort());
    assert.equal(authorities['marriott.room-rates'].reacquisition,'marriott-named-room-read-only');
    assert.equal(readReacquisition['marriott-named-room-read-only'].repeatsClick,false);
    assert.equal(readReacquisition['marriott-named-room-read-only'].returnsNewNodeHandle,true);
    assert.equal(readReacquisition['marriott-named-room-read-only'].finalDeadlineReadMayReacquire,false);
});

test('selector schemas permit bounded public structure, not executable expressions or private attribute oracles', async () => {
    const {publicSelector}=await import('../src/hotel/connector/policy-schema.js');
    for (const selector of ['*','.property-card','.shop-pagination-item.active.t-label-s','input[name="input-text-Rooms & Guests"]','header > a.login-signin','h1,h2,[role="alert"]']) assert.equal(publicSelector.check(selector),true,selector);
    for (const selector of ['','[value^="secret"]','[data-secret]','script:has(*)',':not(:has(*))','a >','a,,button','a; fetch("https://evil.test")','\\73 cript','[name="broken]']) assert.equal(publicSelector.check(selector),false,selector);
});

test('retained IHG references transfer only after proven same-epoch continuity and the previous lease ends', () => {
    const binding:c.RetainedResourceBinding={resource:handle('retained-resource') as c.RetainedResourceBinding['resource'],installationId:id,epoch:owner.epoch,provider:'ihg',purpose:'ihg-anchor',state:'retained',continuityProven:true,previousLeaseEnded:true};
    assert.equal(c.retainedResourceAdmissible(binding,id,owner.epoch),true);
    for(const state of ['claimed','quarantined','close-unconfirmed'] as const) assert.equal(c.retainedResourceAdmissible({...binding,state},id,owner.epoch),false);
    assert.equal(c.retainedResourceAdmissible({...binding,continuityProven:false},id,owner.epoch),false);
    assert.equal(c.retainedResourceAdmissible({...binding,previousLeaseEnded:false},id,owner.epoch),false);
    assert.equal(c.retainedResourceAdmissible(binding,id,'f'.repeat(32)),false);
    assert.equal(c.retainedResourceAdmissible(binding,'other-installation',owner.epoch),false);
});

test('public URL and structured identifier values cannot export unregistered or private destinations', async () => {
    const {publicValueAllowed,projectionPredicates}=await import('../src/hotel/connector/security-registry.js');
    // C0b F6: redirect and rate URLs are private handles only; neither is a public cell or attribute.
    assert.equal(publicPathAllowed(endpoints['ihg.redirect'].projection,['redirectURL']),false);
    assert.ok(!(authorities['marriott.catalog'].attributes as readonly string[]).includes('href'));
    assert.equal(publicValueAllowed('marriott.property',['marshacode'],'member-account-1234'),false);
    assert.ok(projectionPredicates['ihg.offers'][0].require.includes('offer-rewardNights-absent'));
});

test('the DOM export cap includes its wire envelope at 512 KiB', () => {
    const result={document:handle('document'),visitedNodes:12000,complete:true,limit:null,rows:Array.from({length:65},()=>({text:'x'.repeat(8000)}))};
    const frame=reply('document.extract',result);
    const remaining=c.bounds.domExportBytes-s.jsonBytes(frame);
    result.rows.push({text:'x'.repeat(remaining-12)});
    // Account for the row's exact JSON separators instead of assuming character count.
    const last=result.rows.at(-1)!;
    last.text+='x'.repeat(c.bounds.domExportBytes-s.jsonBytes(frame));
    assert.equal(s.jsonBytes(frame),c.bounds.domExportBytes);
    assert.equal(c.validReply(frame),true);
    last.text+='x';assert.equal(c.validReply(frame),false);
});

test('2.10.1: hotels.tab-observation-budget.v1 negotiates larger explicit tab.state/document.probe/tab.wait budgets; omitted-timeout defaults are unchanged', () => {
    const budget = c.tabObservationBudget;
    assert.equal(budget.capability, 'hotels.tab-observation-budget.v1');
    assert.ok(c.connectorCapabilities.includes(budget.capability) && (c.extendedCapabilities as readonly string[]).includes(budget.capability));
    assert.deepEqual(budget.maxTimeoutMs, {'tab.state': 60000, 'document.probe': 60000, 'tab.wait': c.bounds.operationMaxMs});
    // Legacy wire defaults and maxima stay exactly as before for every peer.
    assert.deepEqual([c.methods['tab.state'].defaultTimeoutMs, c.methods['tab.state'].maxTimeoutMs], [2500, 10000]);
    assert.deepEqual([c.methods['document.probe'].defaultTimeoutMs, c.methods['document.probe'].maxTimeoutMs], [2500, 10000]);
    assert.deepEqual([c.methods['tab.wait'].defaultTimeoutMs, c.methods['tab.wait'].maxTimeoutMs], [30000, 60000]);
    const without = c.connectorCapabilities.filter(v => v !== budget.capability);
    const at = (method: c.Method, timeoutMs: number | undefined, capabilities: readonly string[], operationDeadline = 10000 + c.bounds.operationMaxMs) => {
        const req = {...command(method), deadline: operationDeadline, ...(timeoutMs === undefined ? {} : {timeoutMs})};
        if (timeoutMs === undefined) delete (req as {timeoutMs?: number}).timeoutMs;
        return c.validateCommand(req, {...context(method), capabilities, operationDeadline});
    };
    for (const [method, legacy, extended, defaulted] of [['tab.state', 10000, 60000, 2500], ['document.probe', 10000, 60000, 2500], ['tab.wait', 60000, c.bounds.operationMaxMs, 30000]] as const) {
        // Omitted timeout: the legacy default, with or without the capability (no global 10 s default).
        assert.deepEqual(at(method, undefined, c.connectorCapabilities), {ok: true, deadline: 10000 + defaulted}, method);
        assert.deepEqual(at(method, undefined, without), {ok: true, deadline: 10000 + defaulted}, method);
        // Legacy maximum: accepted either way; above it only with the capability.
        assert.deepEqual(at(method, legacy, without), {ok: true, deadline: 10000 + legacy}, method);
        assert.deepEqual(at(method, legacy + 1, without), {ok: false, code: 'update-required'}, method + ' needs the negotiated capability');
        assert.deepEqual(at(method, extended, c.connectorCapabilities), {ok: true, deadline: 10000 + extended}, method);
        assert.deepEqual(at(method, extended + 1, c.connectorCapabilities), {ok: false, code: 'invalid-input'}, method + ' above the negotiated maximum');
        // Still capped by the original operation deadline: a bound, never a renewal.
        assert.deepEqual(at(method, extended, c.connectorCapabilities, 10000 + 5000), {ok: true, deadline: 10000 + 5000}, method);
        assert.equal(c.maxTimeoutMs(method, without), legacy); assert.equal(c.maxTimeoutMs(method, c.connectorCapabilities), extended);
        assert.equal(c.resolveLimits({...command(method), timeoutMs: extended}).timeoutMs, extended, method);
        assert.equal(c.resolveLimits(command(method)).timeoutMs, defaulted, method);
    }
    // No other method receives a larger timeout.
    for (const method of Object.keys(c.methods) as c.Method[]) if (!Object.hasOwn(budget.maxTimeoutMs, method)) assert.equal(c.maxTimeoutMs(method, c.connectorCapabilities), c.methods[method].maxTimeoutMs, method);
    assert.equal(at('tab.state', 3 * 60000, c.connectorCapabilities).ok, false);
    // The command schema admits an operation-length wait; nothing longer.
    assert.equal(c.commandSchema.check({...command('tab.wait'), timeoutMs: c.bounds.operationMaxMs}), true);
    assert.equal(c.commandSchema.check({...command('tab.wait'), timeoutMs: c.bounds.operationMaxMs + 1}), false);
    // Old and new peers: a client requiring the capability refuses an installation without it;
    // an older client (not requiring it) negotiates with the new installation unchanged.
    const hello = (required: string[]) => ({clientId: owner.clientId, logicVersion: '1.0.0', protocols: [{major: 1, minMinor: 0, maxMinor: 0}], requiredCapabilities: required});
    const connector = (capabilities: string[]) => ({release: '1.0.0', build: 'b'.repeat(64), protocol: {major: 1, minor: 0}, capabilities, registryVersion: 1 as const});
    assert.deepEqual(c.negotiate(hello([...c.connectorCapabilities]), connector(without)), {ok: false, code: 'update-required'});
    assert.deepEqual(c.negotiate(hello(without), connector([...c.connectorCapabilities])), {ok: true, protocol: {major: 1, minor: 0}});
    assert.deepEqual(c.negotiate(hello([...c.connectorCapabilities]), connector([...c.connectorCapabilities])), {ok: true, protocol: {major: 1, minor: 0}});
    // Strict results are unchanged: a timed-out attachment returns the plain tab state (document null).
    const tab = {kind: 'tab', id: 'a'.repeat(32)};
    assert.equal(c.outputSchemas['tab.state'].check({tab, document: null, route: null, ready: 'loading', owned: true}), true);
    assert.equal(c.outputSchemas['tab.state'].check({tab, document: null, route: null, ready: 'loading', owned: true, pending: true}), false);
    assert.equal(c.outputSchemas['tab.state'].check({tab, document: null, route: null, ready: 'loading', owned: false}), false);
});
