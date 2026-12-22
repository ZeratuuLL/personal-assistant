import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProfileStore } from '../src/profile.js';
import { adapterFor } from '../src/providers/registry.js';
import { parseArgs } from '../src/args.js';

test('airline profiles with the same alias remain isolated by source', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'airline-profile-'));
  const store = new ProfileStore(root);
  try {
    for (const source of ['alaska', 'delta', 'united'] as const) {
      store.create(source, 'one');
      assert.equal(store.binding(source, 'one').source, source);
      assert.equal(parseArgs(['auth','login','--source',source,'--profile','one']).kind, 'auth-login');
    }
    assert.notEqual(store.directory('delta','one'), store.directory('united','one'));
    await store.remove('delta', 'one', true);
    assert.equal(store.binding('united','one').source, 'united');
    assert.equal(store.binding('alaska','one').source, 'alaska');
  } finally { fs.rmSync(root, {recursive:true, force:true}); }
});

test('experimental airline adapters declare observed flows and reject Alaska fare aliases', () => {
  for (const source of ['delta','united'] as const) {
    const adapter = adapterFor(source);
    assert.equal(adapter.flow.roundTrip, 'outbound-then-return');
    assert.equal(adapter.flow.initialRoundTripPrice, 'starting-from');
    assert.throws(()=>adapter.validateSearch!({
      provider:source, profile:'one', origin:'SEA', destination:'SFO',
      depart:'2099-10-15', returnDate:'2099-10-20', adults:1, children:0, points:false,
      outboundFlight:source==='delta'?'DL3991':'UA677',outboundFare:'Main',
    }), {code:'INVALID_INPUT'});
  }
});
