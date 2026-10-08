import test from 'node:test';
import assert from 'node:assert/strict';
import {marriottAccountProofAction,marriottAccountProofVersion,marriottAccountProofBudgetMs,marriottAccountProofCleanupMs,validMarriottAccountDocumentURL,validMarriottAccountProofRequest,validMarriottAccountProofCommand,validMarriottAccountProofResult,type MarriottAccountProofCommand,type MarriottAccountProofRequest,type MarriottAccountProofResult} from '../src/hotel/providers/marriott/account-protocol.js';

const salt='a'.repeat(64),digest='b'.repeat(64);
const request:MarriottAccountProofRequest={source:'marriott',profile:'personal',action:marriottAccountProofAction,salt};
const authenticated:MarriottAccountProofResult={kind:'marriott-account-proof-v1',source:'marriott',profile:'personal',outcome:'authenticated',stage:'complete',elapsedMs:1200,settleObservation:'exact-ready',proof:{salt,identityDigest:digest},cleanupComplete:true,branch:null,unavailable:null};

test('Marriott account proof request is one exact credential-free operation',()=>{
 assert.equal(validMarriottAccountProofRequest(request),true);
 for(const value of [{...request,source:'hilton'},{...request,profile:'../private'},{...request,action:'read-url'},{...request,salt:'bad'},{...request,credential:{username:'private',password:'private'}},{...request,url:'https://example.invalid'}])assert.equal(validMarriottAccountProofRequest(value),false);
});

test('Marriott proof command v2 carries one bounded integer budget with cleanup reserved inside it',()=>{
 assert.equal(marriottAccountProofVersion,10);assert.deepEqual(marriottAccountProofBudgetMs,{min:15000,max:68500});
 for(const budgetMs of [15000,20500,68500])assert.equal(validMarriottAccountProofCommand({...request,budgetMs}),true);
 for(const value of [request,{...request,budgetMs:14999},{...request,budgetMs:68501},{...request,budgetMs:20000.5},{...request,budgetMs:'20500'},{...request,budgetMs:20500,url:'https://example.invalid'},{...request,salt:'bad',budgetMs:20500}])assert.equal(validMarriottAccountProofCommand(value),false,JSON.stringify(value));
 assert.equal(validMarriottAccountProofRequest({...request,budgetMs:20500}),false,'caller requests stay budget-free');
 assert.deepEqual([15000,20500,68500].map(marriottAccountProofCleanupMs),[4000,4000,9785]);
 assert.equal(validMarriottAccountProofResult(authenticated,{...request,budgetMs:20500} as MarriottAccountProofCommand),true);
});

test('authenticated result carries exactly the requested salted proof and confirmed cleanup',()=>{
 assert.equal(validMarriottAccountProofResult(authenticated,request),true);
 for(const patch of [{proof:null},{proof:{salt:'c'.repeat(64),identityDigest:digest}},{proof:{salt,identityDigest:'bad'}},{stage:'second-read'},{settleObservation:'pending'},{cleanupComplete:false},{privateMember:'123456'}])assert.equal(validMarriottAccountProofResult({...authenticated,...patch},request),false);
});

test('finite failures cannot carry a proof and cleanup failure has a distinct invariant',()=>{
 for(const outcome of ['signed-out','access-denied','unavailable'] as const)assert.equal(validMarriottAccountProofResult({...authenticated,outcome,proof:null},request),true);
 assert.equal(validMarriottAccountProofResult({...authenticated,outcome:'context-changed',stage:'second-read',proof:null},request),true);
 assert.equal(validMarriottAccountProofResult({...authenticated,outcome:'cleanup-failed',stage:'cleanup',proof:null,cleanupComplete:false},request),true);
 for(const value of [{...authenticated,outcome:'signed-out',proof:authenticated.proof},{...authenticated,outcome:'signed-out',stage:'first-read',proof:null},{...authenticated,outcome:'cleanup-failed',stage:'cleanup',proof:null},{...authenticated,outcome:'timeout',proof:null},{...authenticated,outcome:'context-changed',proof:null}])assert.equal(validMarriottAccountProofResult(value,request),false);
});

test('only fixed query-free Marriott account documents are eligible',()=>{
 for(const href of ['https://www.marriott.com/','https://www.marriott.com/default.mi','https://www.marriott.com/en-us/default.mi','https://www.marriott.com/en_US/default.mi'])assert.equal(validMarriottAccountDocumentURL(href),true);
 for(const href of ['https://www.marriott.com/sign-in.mi','https://www.marriott.com/default.mi?account=private','https://www.marriott.com/en-us/default.mi#private','https://user@www.marriott.com/','https://example.com/'])assert.equal(validMarriottAccountDocumentURL(href),false);
});
