import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {ProfileStore} from '../src/profile.js';
import {airlineSession} from '../src/providers/airline-session.js';

test('login reuses a signed-in profile without manual setup; access failures never open login',
  {skip: process.env.FLIGHT_BROWSER_TEST !== '1'}, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flight-login-preflight-'));
    const store = new ProfileStore(root);
    store.create('alaska', 'fixture');
    let status = 200;
    let challenge = false;
    let renewal = false;
    const requests: string[] = [];
    const server = http.createServer((req, res) => {
      requests.push(req.url!);
      const renewHere = renewal && req.url === '/login';
      res.writeHead(status, {'Content-Type': 'text/html', ...(renewHere ? {'Set-Cookie': 'fixture_session=present; Max-Age=600; HttpOnly; Path=/'} : {})});
      res.end(challenge ? '<h1>Access Denied</h1>' : renewal && !renewHere && !req.headers.cookie?.includes('fixture_session=present') ?
        '<button>Sign in</button>' : '<button>Sign out</button>');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + (server.address() as {port: number}).port;
    let manualNotifications = 0;
    let manualPreparations = 0;
    const session = airlineSession({source: 'alaska', origin,
      checkUrl: origin + '/check', loginUrl: origin + '/login',
      prepareLogin: async () => { manualPreparations++; },
    }, store);
    const options = {onManualLoginReady: () => { manualNotifications++; }};
    try {
      // Includes repeated clean profile reopen, with no visible login or prompt.
      await session.login('fixture', options);
      await session.login('fixture', options);
      for (const [httpStatus, code] of [[403, 'AUTH_INTERACTION_REQUIRED'], [429, 'RATE_LIMITED'], [444, 'NETWORK_ERROR'], [503, 'NETWORK_ERROR']] as const) {
        status = httpStatus;
        await assert.rejects(session.login('fixture', options), {code});
      }
      status = 200;
      challenge = true;
      await assert.rejects(session.login('fixture', options), {code: 'ACCESS_CHALLENGE'});
      assert.ok(!requests.includes('/login'));
      challenge = false;
      renewal = true;
      await session.login('fixture', options);
      assert.equal(manualNotifications, 0);
      assert.equal(manualPreparations, 1);
      assert.ok(requests.includes('/check'));
      assert.equal(requests.filter(p => p === '/login').length, 1);
      assert.equal(requests.at(-1)?.startsWith('/check') || requests.at(-1) === '/favicon.ico', true);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      fs.rmSync(root, {recursive: true, force: true});
    }
  });
