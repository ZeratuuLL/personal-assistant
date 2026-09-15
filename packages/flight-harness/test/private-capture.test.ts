import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
  assert.equal(fs.statSync(path.dirname(first)).mode&0o777,0o700);
  const checkout=path.join(root,'checkout');
  fs.mkdirSync(checkout);fs.writeFileSync(path.join(checkout,'.git'),'gitdir: /fixture');
  assert.throws(()=>writePrivateCapture('fixture response',path.join(checkout,'state')),/checkout/);
  const linked=path.join(root,'linked');fs.symlinkSync(checkout,linked);
  assert.throws(()=>writePrivateCapture('fixture response',path.join(linked,'state')),/checkout/);
  assert.throws(()=>writePrivateCapture('fixture response','relative-state'),/device directory/);
  const broken=path.join(root,'broken');fs.symlinkSync(path.join(root,'missing'),broken);
  assert.throws(()=>writePrivateCapture('fixture response',path.join(broken,'state')),/Unsafe/);
  const deviceLink=path.join(root,'device-link');fs.symlinkSync(directory,deviceLink);
  assert.throws(()=>writePrivateCapture('fixture response',deviceLink),/Unsafe/);
  assert.throws(()=>writePrivateCapture('fixture response',path.join(deviceLink,'state')),/Unsafe/);
  const file=path.join(root,'regular-file');fs.writeFileSync(file,'fixture');
  assert.throws(()=>writePrivateCapture('fixture response',file),/Unsafe/);
});

test('response and metadata captures use separate owner-only default device directories on every run', t => {
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'capture-device-home-'));
  const originalHome=process.env.HOME;
  t.after(()=>{
    if(originalHome===undefined)delete process.env.HOME;
    else process.env.HOME=originalHome;
    fs.rmSync(home,{recursive:true,force:true});
  });
  process.env.HOME=home;
  fs.mkdirSync(path.join(home,'.git'));
  const metadata={capturedAt:'2026-09-13T00:00:00Z',status:200,bytes:16,note:'Synthetic regression data'};
  const first=writePrivateCapture('fixture response',undefined,{responseName:'response.txt',metadata});
  const second=writePrivateCapture('second response',undefined,{responseName:'response.txt',metadata:{...metadata,bytes:15}});
  assert.notEqual(path.dirname(first),path.dirname(second));
  for(const file of [first,second]){
    const directory=path.dirname(file);
    assert.equal(path.dirname(directory),path.join(home,'Library','Application Support','Personal Assistant','diagnostics'));
    assert.equal(path.basename(file),'response.txt');
    assert.deepEqual(fs.readdirSync(directory).sort(),['metadata.json','response.txt']);
    const meta=path.join(directory,'metadata.json');
    assert.equal(JSON.parse(fs.readFileSync(meta,'utf8')).status,200);
    for(const privateFile of [file,meta]){
      const info=fs.statSync(privateFile);
      assert.equal(info.mode&0o777,0o600);
      assert.equal(info.uid,process.getuid?.());
    }
    assert.equal(fs.statSync(directory).mode&0o777,0o700);
  }
  assert.equal(fs.readFileSync(first,'utf8'),'fixture response');
  assert.equal(fs.readFileSync(second,'utf8'),'second response');
  assert.equal(JSON.parse(fs.readFileSync(path.join(path.dirname(first),'metadata.json'),'utf8')).bytes,16);
  assert.equal(fs.existsSync(path.join(home,'.data')),false);
  const homeLink=path.join(home,'home-link');fs.symlinkSync(home,homeLink);
  process.env.HOME=homeLink;
  const throughHomeLink=writePrivateCapture('symlink home response');
  assert.equal(fs.realpathSync(path.dirname(path.dirname(throughHomeLink))),fs.realpathSync(path.dirname(path.dirname(first))));
  const project=path.join(home,'project');fs.mkdirSync(project);fs.mkdirSync(path.join(project,'.git'));
  assert.throws(()=>writePrivateCapture('fixture response',path.join(homeLink,'project','diagnostics')),/checkout/);
});
