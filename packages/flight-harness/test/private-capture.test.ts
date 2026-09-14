import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error Standalone development diagnostic helper.
import {writePrivateCapture} from '../scripts/private-capture.mjs';

test('private captures use unique device files and reject checkout/symlink targets', t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'capture-storage-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const directory=path.join(root,'device','diagnostics');
  const first=writePrivateCapture('fixture response',directory);
  const second=writePrivateCapture('second response',directory);
  assert.notEqual(first,second);
  assert.equal(fs.readFileSync(first,'utf8'),'fixture response');
  assert.equal(fs.statSync(first).mode&0o777,0o600);
  const checkout=path.join(root,'checkout');
  fs.mkdirSync(checkout);fs.writeFileSync(path.join(checkout,'.git'),'gitdir: /fixture');
  assert.throws(()=>writePrivateCapture('fixture response',path.join(checkout,'state')),/checkout/);
  const linked=path.join(root,'linked');fs.symlinkSync(checkout,linked);
  assert.throws(()=>writePrivateCapture('fixture response',path.join(linked,'state')),/checkout/);
});
