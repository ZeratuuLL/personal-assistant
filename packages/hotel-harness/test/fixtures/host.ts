import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import type { HotelHost } from '../../../browser-extension/src/hotel/host.js';
import { extensionId, type Connection } from '../../../browser-extension/src/install.js';
import { hotelConnectionRoot } from '../../src/browser-connection.js';
import { Sessions } from '../../src/session.js';

// Optional capabilities stay absent unless a scenario enables them. Required
// operations reject by default; a test must supply every allowed interaction.
export function hotelHost(overrides: Partial<HotelHost>): HotelHost {
 const unexpected = async (): Promise<never> => assert.fail('Unexpected hotel host operation');
 return { wait: unexpected, close: unexpected, run: unexpected, search: unexpected, recover: unexpected, marriottPublicPrices: unexpected, ...overrides };
}
const publicKey = generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'}).toString('base64');
export const writePrivateJSON = (file:string,value:unknown) => fs.writeFileSync(file,JSON.stringify(value)+'\n',{mode:0o600});
// Filesystem-only installation. Tests still use the real readers and locks; no
// browser, host listener, device profile, credential or account binding is created.
// 2.8.1: every Hilton transaction and saved delivery takes a real UDP admission endpoint at the
// connection port, so independent fixtures (also across parallel test files and worktrees) get
// independent ports by default. A concurrency scenario shares one by passing `port` explicitly.
const fixturePorts = new Set<number>();
export function fixturePort(): number {
 for (;;) {
  const port = 20000 + Math.floor(Math.random() * 40000);
  if (!fixturePorts.has(port)) { fixturePorts.add(port); return port; }
 }
}
export function hotelConnectionFixture(t:TestContext, options:{profile?:string;port?:number;token?:string;legacySettings?:boolean;configured?:boolean;sessions?:(root:string)=>Sessions}={}) {
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'hotel-connection-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const profile=options.profile??'transport',sessions=options.sessions?.(path.join(root,'sessions'))??new Sessions(path.join(root,'sessions'));
 const directory=sessions.ensure('hilton',profile),bridge=hotelConnectionRoot(directory);
 const connection:Connection={version:2,token:options.token??'a'.repeat(64),port:options.port??fixturePort(),publicKey,extensionId:extensionId(publicKey),extensionDirectory:'extension'};
 if(options.configured!==false){
  for(const dir of [bridge,path.join(bridge,'extension'),path.join(directory,'.hotel-browser-chrome')])fs.mkdirSync(dir,{mode:0o700});
  writePrivateJSON(path.join(bridge,'connection.json'),connection);
  writePrivateJSON(path.join(bridge,'hotel.json'),options.legacySettings?{version:1,source:'hilton',profile,browserSubdir:'.hotel-browser-chrome'}:{version:2,source:'hilton',profile});
 }
 return {root,sessions,directory,bridge,connection};
}
