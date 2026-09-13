import test from 'node:test';import assert from 'node:assert/strict';
import {localBridgeAvailable} from '../src/local-bridge-probe.js';
test('local availability probe uses no credentials or body and accepts listener404',async()=>{
 let calls=0;const fetcher=async(input:URL|RequestInfo,init?:RequestInit)=>{calls++;assert.equal(String(input),'http://127.0.0.1:45678/browser');assert.equal(init?.method,'HEAD');assert.equal(init?.redirect,'error');assert.equal(init?.cache,'no-store');assert.equal(init?.credentials,'omit');assert.equal(init?.headers,undefined);assert.equal(init?.body,undefined);assert.ok(init?.signal);return new Response(null,{status:404});};
 assert.equal(await localBridgeAvailable('ws://127.0.0.1:45678/browser',fetcher as typeof fetch),true);assert.equal(calls,1);
});
test('absent or untrusted local listener is unavailable without leaking errors',async()=>{
 let calls=0;const fetcher=async()=>{calls++;throw Error('PRIVATE');};
 assert.equal(await localBridgeAvailable('ws://127.0.0.1:45678/browser',fetcher),false);assert.equal(calls,1);
 for(const url of ['wss://127.0.0.1:45678/browser','ws://example.com:45678/browser','ws://127.0.0.1:45678/browser?secret=x','ws://u:p@127.0.0.1:45678/browser','ws://127.0.0.1:45678/other'])assert.equal(await localBridgeAvailable(url,fetcher),false);
 assert.equal(calls,1);
});
