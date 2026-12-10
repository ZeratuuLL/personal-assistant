import test from 'node:test';
import assert from 'node:assert/strict';
import {validProfile,requestContext} from '../src/protocol.js';
import {validAccountRequest} from '../src/account-protocol.js';
import {validAlaskaSearchRequest} from '../src/alaska-search-protocol.js';
import {validHotelRequest} from '../src/hotel/protocol.js';
import {validHotelRecoveryRequest,validMarriottRecoveryOperation,recoveryResultMatchesRequest} from '../src/hotel/recovery-protocol.js';

const salt='a'.repeat(64),proof={salt,identityDigest:'b'.repeat(64)};

test('a profile alias is name segments joined by single dots, 32 characters at most',()=>{
 const longest='a'.repeat(15)+'.'+'b'.repeat(16);
 for(const profile of ['a','-','default','fixture','lifeng_wei','abc-123','a'.repeat(32),'lifeng.wei','a.b-c.d_e',longest])assert.equal(validProfile(profile),true,profile);
 for(const profile of ['','.','..','.a','a.','a..b','../x','a/b','a b','A','a.B','a.ä','a\u0000b','a\n','lifeng.wei\n','\nlifeng.wei','a'.repeat(33),'a'+longest,null,undefined,7,['a']])
  assert.equal(validProfile(profile),false,JSON.stringify(profile));
});

test('each extension request boundary accepts a dotted profile alias and rejects a malformed one',()=>{
 const query={origin:'SEA',destination:'SFO',depart:'2026-09-06',returnDate:'2026-09-10',adults:1,children:0,points:false,outboundFlight:null,outboundFare:null};
 const credential={username:'synthetic',password:'SYNTHETIC_PASSWORD'};
 const boundaries:[string,(profile:string)=>boolean][]=[
  ['bridge context',profile=>{try{return requestContext('delta',profile).profile===profile;}catch{return false;}}],
  ['account request',profile=>validAccountRequest({action:'diagnose',source:'united',profile})],
  ['Alaska search request',profile=>validAlaskaSearchRequest({action:'alaska-search',source:'alaska',profile,expected:proof,query})],
  ['hotel account request',profile=>validHotelRequest({source:'ihg',profile,action:'check',expected:proof})],
  ['hotel recovery request',profile=>validHotelRecoveryRequest({action:'recover',source:'hilton',profile,expected:proof,credential,automaticTimeoutMs:1000})],
  ['Marriott manual recovery',profile=>validMarriottRecoveryOperation({action:'manual',source:'marriott',profile,salt,automaticTimeoutMs:1000})],
  ['recovery result scope',profile=>recoveryResultMatchesRequest({status:'authenticated',proof},{source:'marriott',profile,salt})],
 ];
 for(const [name,accepts] of boundaries){
  assert.equal(accepts('lifeng.wei'),true,name+' accepts a dotted alias');
  assert.equal(accepts('lifeng_wei'),true,name+' still accepts an undotted alias');
  assert.equal(accepts('a..b'),false,name+' rejects a doubled dot');
 }
});
