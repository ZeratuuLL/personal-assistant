import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHiltonState,type HotelBrowserBinding} from '../../hotel-state/src/hilton.js';
import {HotelError} from '../src/errors.js';
// Legacy marker codec (migration input only; the live runtime reads the common attempt record).
const {clearHiltonRecoverySuppression,hiltonRecoverySuppressed,hotelConnectionRoot,suppressHiltonRecovery}=createHiltonState(code=>new HotelError(code));

function fixture(){
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'hotel-hilton-suppression-'));fs.chmodSync(directory,0o700);
 const root=hotelConnectionRoot(directory);fs.mkdirSync(root,{mode:0o700});
 const binding:HotelBrowserBinding={version:1,source:'hilton',profile:'fixture',extensionId:'a'.repeat(32),establishedAt:1,salt:'b'.repeat(64),identityDigest:'c'.repeat(64)};
 return {directory,root,binding,close:()=>fs.rmSync(directory,{recursive:true,force:true})};
}
test('Hilton password-effect suppression is private, scoped, durable and explicitly clearable',t=>{
 const f=fixture();t.after(f.close);assert.equal(hiltonRecoverySuppressed(f.directory,f.binding),false);
 suppressHiltonRecovery(f.directory,f.binding);const file=path.join(f.root,'recovery-suppression.json');
 assert.equal(fs.statSync(file).mode&0o777,0o600);assert.equal(hiltonRecoverySuppressed(f.directory,f.binding),true);
 assert.throws(()=>hiltonRecoverySuppressed(f.directory,{...f.binding,extensionId:'d'.repeat(32)}),{code:'HOTEL_BROWSER_STATE_INVALID'});
 assert.equal(clearHiltonRecoverySuppression(f.directory,f.binding),true);assert.equal(hiltonRecoverySuppressed(f.directory,f.binding),false);
 assert.equal(clearHiltonRecoverySuppression(f.directory,f.binding),false);
});
test('Hilton markers are v2 with a random attempt id and are released only by an exact match',t=>{
 const f=fixture();t.after(f.close);const file=path.join(f.root,'recovery-suppression.json');
 const first=suppressHiltonRecovery(f.directory,f.binding);
 assert.equal(first.version,2);assert.match((first as {attemptId:string}).attemptId,/^[a-f0-9]{32}$/);
 assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),first,'returns exactly what was written');
 // A different attempt, or the same attempt id with another createdAt, never clears it.
 for(const other of [{...first,attemptId:'e'.repeat(32)},{...first,createdAt:first.createdAt+1}])
  {assert.equal(clearHiltonRecoverySuppression(f.directory,f.binding,other as never),false);assert.equal(hiltonRecoverySuppressed(f.directory,f.binding),true);}
 // A replacement written by another attempt is left in place for the first attempt.
 const second=suppressHiltonRecovery(f.directory,f.binding);
 assert.equal(clearHiltonRecoverySuppression(f.directory,f.binding,first),false);assert.equal(hiltonRecoverySuppressed(f.directory,f.binding),true);
 assert.equal(clearHiltonRecoverySuppression(f.directory,f.binding,second),true);assert.equal(fs.existsSync(file),false);
 assert.equal(clearHiltonRecoverySuppression(f.directory,f.binding,second),false,'absent marker is not a clear');
});
test('legacy v1 Hilton markers stay readable and suppressing but are never released by an attempt',t=>{
 const f=fixture();t.after(f.close);const file=path.join(f.root,'recovery-suppression.json');
 const v2=suppressHiltonRecovery(f.directory,f.binding),legacy={...v2,version:1} as Record<string,unknown>;delete legacy.attemptId;
 fs.writeFileSync(file,JSON.stringify(legacy),{mode:0o600});
 assert.equal(hiltonRecoverySuppressed(f.directory,f.binding),true);
 assert.equal(clearHiltonRecoverySuppression(f.directory,f.binding,v2),false);assert.equal(hiltonRecoverySuppressed(f.directory,f.binding),true);
 // Malformed attempt ids, or an attempt id on a v1 marker, fail closed.
 for(const bad of [{...v2,attemptId:'PRIVATE'},{...legacy,attemptId:'e'.repeat(32)}]){
  fs.writeFileSync(file,JSON.stringify(bad),{mode:0o600});assert.throws(()=>hiltonRecoverySuppressed(f.directory,f.binding),{code:'HOTEL_BROWSER_STATE_INVALID'});
 }
});
test('malformed or public Hilton suppression state fails closed',t=>{
 for(const change of [(file:string)=>fs.writeFileSync(file,'{}',{mode:0o600}),(file:string)=>{fs.writeFileSync(file,'{}',{mode:0o600});fs.chmodSync(file,0o644);},(file:string)=>fs.symlinkSync('/dev/null',file)]){
  const f=fixture();t.after(f.close);const file=path.join(f.root,'recovery-suppression.json');change(file);
  assert.throws(()=>hiltonRecoverySuppressed(f.directory,f.binding),{code:'HOTEL_BROWSER_STATE_INVALID'});
 }
});
