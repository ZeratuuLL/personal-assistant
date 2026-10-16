import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { extensionId } from '../../browser-extension/src/install.js';
import { HotelError } from '../src/errors.js';
import { marriottPublicRouteName,setupMarriottPublicRoute } from '../src/providers/marriott/state.js';
import { Sessions } from '../src/session.js';

const denied=(value:()=>unknown,code:HotelError['code'])=>assert.throws(value,e=>e instanceof HotelError&&e.code===code);

function writeConnection(bridge:string){
 const publicKey=generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'}).toString('base64');
 const connection={version:2 as const,token:'a'.repeat(64),port:23456,publicKey,extensionId:extensionId(publicKey),extensionDirectory:'extension'};
 fs.writeFileSync(path.join(bridge,'connection.json'),JSON.stringify(connection),{mode:0o600});
 return connection;
}
function fixture(){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'marriott-account-state-')));
 const sessions=new Sessions(path.join(root,'profiles'));
 const directory=sessions.ensure('hilton','transport'),bridge=path.join(directory,'.hotel-browser-bridge');
 fs.mkdirSync(bridge,{mode:0o700});fs.mkdirSync(path.join(bridge,'extension'),{mode:0o700});
 const connection=writeConnection(bridge);
 fs.writeFileSync(path.join(bridge,'hotel.json'),JSON.stringify({version:2,source:'hilton',profile:'transport'}),{mode:0o600});
 fs.writeFileSync(path.join(bridge,'account.json'),'untouched-hilton-marker',{mode:0o600});
 return {root,sessions,bridge,connection,close:()=>fs.rmSync(root,{recursive:true,force:true})};
}
async function route(sessions:Sessions,profile='personal',transportProfile='transport'){
 await setupMarriottPublicRoute(profile,'hilton',transportProfile,sessions);
}
function assertUntouchedHilton(f:ReturnType<typeof fixture>){assert.equal(fs.readFileSync(path.join(f.bridge,'account.json'),'utf8'),'untouched-hilton-marker');}

// Profile/route state only: setup writes the exact route and never reads or writes an account binding.
test('route setup writes the exact private route, ignores any binding file and never touches Hilton state',async t=>{
 const f=fixture();t.after(f.close);
 const directory=f.sessions.ensure('marriott','personal'),binding=path.join(directory,'.marriott-account-binding.json');
 fs.writeFileSync(binding,'obsolete consumer-ID binding',{mode:0o600});
 const text=await setupMarriottPublicRoute('personal','hilton','transport',f.sessions);
 assert.match(text,/auth check --source marriott --profile personal/);assert.doesNotMatch(text,/attach|bind/);
 const file=path.join(directory,marriottPublicRouteName);
 assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),{version:1,source:'marriott',profile:'personal',transport:{source:'hilton',profile:'transport'}});
 assert.equal(fs.statSync(file).mode&0o777,0o600);
 assert.equal(fs.readFileSync(binding,'utf8'),'obsolete consumer-ID binding');
 assertUntouchedHilton(f);
 await assert.rejects(setupMarriottPublicRoute('personal','ihg','transport',f.sessions),(e:unknown)=>e instanceof HotelError&&e.code==='HOTEL_BROWSER_UNSUPPORTED');
});
