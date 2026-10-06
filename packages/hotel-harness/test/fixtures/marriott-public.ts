import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { extensionId } from '../../../browser-extension/src/install.js';
import { setupMarriottPublicRoute } from '../../src/providers/marriott/state.js';
import { Sessions } from '../../src/session.js';

export function marriottFixture(t:TestContext){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'marriott-public-service-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const sessions=new Sessions(path.join(root,'profiles')),directory=sessions.ensure('hilton','transport'),bridge=path.join(directory,'.hotel-browser-bridge');
 fs.mkdirSync(bridge,{mode:0o700});fs.mkdirSync(path.join(directory,'.hotel-browser-chrome'),{mode:0o700});fs.mkdirSync(path.join(bridge,'extension'),{mode:0o700});
 const publicKey=generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'}).toString('base64');
 const connection={version:2 as const,token:'a'.repeat(64),port:23456,publicKey,extensionId:extensionId(publicKey),extensionDirectory:'extension'};
 fs.writeFileSync(path.join(bridge,'connection.json'),JSON.stringify(connection),{mode:0o600});
 fs.writeFileSync(path.join(bridge,'hotel.json'),JSON.stringify({version:2,source:'hilton',profile:'transport'}),{mode:0o600});
 fs.writeFileSync(path.join(bridge,'account.json'),'not-an-account',{mode:0o600});
 return {root,sessions,bridge,connection,route:()=>setupMarriottPublicRoute('personal','hilton','transport',sessions)};
}
