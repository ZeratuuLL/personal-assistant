import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Page, Request, Response } from 'playwright-core';
import { observeNetwork, hasBlockedPageData } from '../src/network-diagnostics.js';
import { withDiagnostics, reportFailure } from '../src/diagnostics.js';
import { FlightError } from '../src/errors.js';

test('network diagnostics capture only bounded categories and never URLs or identifiers', async () => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'flight-network-'));
  const page=new EventEmitter();
  try {
    await withDiagnostics(async () => {
      const stop=observeNetwork(page as unknown as Page,'united.com');
      const request=(url:string, error='secret raw exception') => ({
        url:()=>url, resourceType:()=> 'fetch', failure:()=>({errorText:error}),
      }) as Request;
      const response=(url:string,status:number)=>({
        request:()=>request(url), status:()=>status,
      }) as Response;
      page.emit('response',response('https://www.united.com/private?account=SECRET',403));
      page.emit('response',response('https://api.united.com/private?token=SECRET',403));
      page.emit('response',response('https://notunited.com/private',401));
      page.emit('requestfailed',request('https://www.united.com/private','net::ERR_HTTP2_PROTOCOL_ERROR'));
      page.emit('requestfailed',request('https://www.united.com/private'));
      assert.equal(hasBlockedPageData(page as unknown as Page),false);
      page.emit('response',response('https://unrelated.com/data',444));
      assert.equal(hasBlockedPageData(page as unknown as Page),false);
      page.emit('response',response('https://www.united.com/data?token=SECRET',444));
      assert.equal(hasBlockedPageData(page as unknown as Page),true);
      stop();
      page.emit('response',response('https://www.united.com/private',500));
      const saved=reportFailure(new FlightError('LOGIN_FLOW_FAILED'),{source:'united',profile:'one'},root);
      const text=fs.readFileSync(saved.logPath!,'utf8');
      assert.deepEqual(JSON.parse(text).events.map((e:{step:string})=>e.step),
        ['network-http-403','network-http2-error','network-request-failed','network-http-444']);
      assert.doesNotMatch(text,/SECRET|https:|private\?|secret raw exception/);
      assert.equal(saved.exitCode,19);
      assert.equal(page.listenerCount('response'),0);
      assert.equal(page.listenerCount('requestfailed'),0);
    });
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});
