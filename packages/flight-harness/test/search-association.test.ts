// Observed live (C1): a United search on the joint installation ended at
// ACCOUNT_BINDING_INVALID with no way for the call to associate. A search now
// associates an absent binding once, against the same profile's own proof.
import test from 'node:test';
import assert from 'node:assert/strict';
import {admitSearchWithAssociation,jointAssociationEligible} from '../src/joint-association.js';
import {FlightError} from '../src/errors.js';
import type {InstallationTarget} from '../../browser-extension/src/installation-target.js';

const target={kind:'joint',extensionId:'a'.repeat(32)} as const satisfies InstallationTarget;
const legacyId='b'.repeat(32);
const proof={salt:'c'.repeat(64),identityDigest:'d'.repeat(64)};
const binding={version:1,source:'united',profile:'fixture',extensionId:legacyId,...proof};
type Readers=NonNullable<Parameters<typeof jointAssociationEligible>[4]>;
function readers(overrides:{joint?:()=>unknown;legacy?:(source:string)=>unknown;managed?:()=>unknown;completed?:()=>unknown}={}):Readers {
 return {
  completed:(()=>overrides.completed?overrides.completed():'e'.repeat(64)) as Readers['completed'],
  connection:((t:InstallationTarget)=>({extensionId:t.kind==='joint'?target.extensionId:legacyId})) as unknown as Readers['connection'],
  binding:((_d:string,source:string,_p:string,_id:string,t:InstallationTarget)=>t.kind==='joint'?overrides.joint?.():overrides.legacy?overrides.legacy(source):source==='united'?binding:undefined) as Readers['binding'],
  managed:(()=>overrides.managed?.()) as Readers['managed'],
 };
}
const invalid=()=>{throw new FlightError('ACCOUNT_BINDING_INVALID');};

test('only an absent joint binding with the same source and profile proof is eligible',()=>{
 assert.equal(jointAssociationEligible(target,'/x','united','fixture',readers()),true);
 // Alaska's managed identity proves only an Alaska binding.
 assert.equal(jointAssociationEligible(target,'/x','united','fixture',readers({legacy:()=>undefined,managed:()=>({proof})})),false);
 assert.equal(jointAssociationEligible(target,'/x','alaska','fixture',readers({legacy:()=>undefined,managed:()=>({proof})})),true);
 // Delta needs its own legacy proof; United's is never read for it.
 assert.equal(jointAssociationEligible(target,'/x','delta','fixture',readers()),false);
 // A present, malformed or unreadable joint binding, or an incomplete installation, fails as before.
 assert.equal(jointAssociationEligible(target,'/x','united','fixture',readers({joint:()=>binding})),false);
 assert.equal(jointAssociationEligible(target,'/x','united','fixture',readers({joint:invalid})),false);
 assert.equal(jointAssociationEligible(target,'/x','united','fixture',readers({completed:()=>undefined})),false);
 assert.equal(jointAssociationEligible({kind:'legacy'},'/x','united','fixture',readers()),false);
});

test('admission associates once, only on an absent binding, and never retries',async()=>{
 let associations=0,admissions=0;
 const associate=async()=>{associations++;};
 assert.equal(await admitSearchWithAssociation(()=>{admissions++;return 'ok';},()=>true,associate,'united'),'ok');
 assert.equal(associations,0);
 await assert.rejects(admitSearchWithAssociation(()=>{throw new FlightError('PROFILE_NOT_FOUND');},()=>true,associate,'united'),{code:'PROFILE_NOT_FOUND'});
 await assert.rejects(admitSearchWithAssociation(invalid,()=>false,associate,'united'),{code:'ACCOUNT_BINDING_INVALID'});
 assert.equal(associations,0);
 admissions=0;
 assert.equal(await admitSearchWithAssociation(()=>{if(++admissions===1)invalid();return 'bound';},()=>true,associate,'united'),'bound');
 assert.equal(associations,1);assert.equal(admissions,2);
 // Still refused after the association: the call fails, with no second association.
 associations=0;
 await assert.rejects(admitSearchWithAssociation(invalid,()=>true,associate,'united'),{code:'ACCOUNT_BINDING_INVALID'});
 assert.equal(associations,1);
});
