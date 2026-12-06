// Read-only reader for identity evidence a profile saved while it was bound
// through the former managed Firefox. The repository no longer runs Firefox; a
// profile that still holds such a binding keeps it as a second expected identity
// on the Chrome route. Two files are read, and only for that purpose: the binding
// in the profile folder (by the binding reader, under the name below) and the
// connection file in the former state folder, which validates it.
// This module opens files for reading only. It creates no folder, takes no lock,
// writes nothing and starts nothing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,createPublicKey} from 'node:crypto';
import {BridgeError} from '../../browser-extension/src/errors.js';
import {exactKeys} from '../../browser-extension/src/protocol.js';
import type {Connection} from '../../browser-extension/src/install.js';

export const formerBindingFile='.firefox-account-binding.json';
// The label under which this evidence has always entered the saved-results stamp.
export const formerStampLabel='firefox';
export type FormerConnection=Connection & {origin:string};

export function defaultFormerRoot():string {
 const home=os.homedir();
 const base=process.platform==='darwin'?path.join(home,'Library','Application Support'):
  process.platform==='win32'?process.env.LOCALAPPDATA||path.join(home,'AppData','Local'):
  process.env.XDG_DATA_HOME||path.join(home,'.local','share');
 return path.join(base,'Personal Assistant','firefox-browser');
}
function outsideCheckout(root:string):void {
 if(!path.isAbsolute(root))throw new BridgeError('INVALID_INPUT');
 let current=root;
 while(!fs.existsSync(current))current=path.dirname(current);
 current=fs.realpathSync(current);
 for(;;){
  if(fs.existsSync(path.join(current,'.git')))throw new BridgeError('BRIDGE_STATE_IN_REPOSITORY');
  const parent=path.dirname(current);if(parent===current)break;current=parent;
 }
}
function privateDirectory(directory:string):void {
 const stat=fs.lstatSync(directory,{throwIfNoEntry:false});
 if(!stat)throw new BridgeError('BRIDGE_SETUP_REQUIRED');
 if(!stat.isDirectory()||stat.isSymbolicLink()||(process.getuid&&stat.uid!==process.getuid())||
   (process.platform!=='win32'&&(stat.mode&0o777)!==0o700))throw new BridgeError('BRIDGE_STATE_INVALID');
}
function privateRead(file:string,limit=32768):string {
 let fd:number|undefined;
 try{
  if(fs.lstatSync(file).isSymbolicLink())throw new BridgeError('BRIDGE_STATE_INVALID');
  fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0)|(fs.constants.O_NONBLOCK??0));
  const stat=fs.fstatSync(fd);
  if(!stat.isFile()||stat.size>limit||(process.getuid&&stat.uid!==process.getuid())||
    (process.platform!=='win32'&&(stat.mode&0o777)!==0o600))throw new BridgeError('BRIDGE_STATE_INVALID');
  return fs.readFileSync(fd,'utf8');
 }catch(error){if(error instanceof BridgeError)throw error;throw new BridgeError('BRIDGE_STATE_INVALID');}
 finally{if(fd!==undefined)fs.closeSync(fd);}
}
function extensionIdFor(key:string):string {
 const bytes=Buffer.from(key,'base64');
 const parsed=createPublicKey({key:bytes,format:'der',type:'spki'});
 if(parsed.asymmetricKeyType!=='rsa'||(parsed.asymmetricKeyDetails?.modulusLength??0)<2048)throw new BridgeError('BRIDGE_STATE_INVALID');
 return [...createHash('sha256').update(bytes).digest('hex').slice(0,32)].map(c=>String.fromCharCode(97+parseInt(c,16))).join('');
}
function validState(v:Record<string,unknown>):boolean {
 return v.version===2&&typeof v.token==='string'&&/^[a-f0-9]{64}$/.test(v.token)&&
  Number.isInteger(v.port)&&Number(v.port)>=1024&&Number(v.port)<=65535&&
  typeof v.publicKey==='string'&&/^[A-Za-z0-9+/]+={0,2}$/.test(v.publicKey)&&
  typeof v.extensionId==='string'&&v.extensionId===extensionIdFor(v.publicKey)&&
  v.extensionDirectory==='extension'&&
  typeof v.uuid==='string'&&/^[0-9a-f-]{36}$/.test(v.uuid)&&v.origin==='moz-extension://'+v.uuid&&
  v.gecko==='personal-assistant@local.invalid';
}
/** The validated connection record of the former state folder, as it was read while that route existed. */
export function readFormerConnection(root=defaultFormerRoot()):FormerConnection {
 outsideCheckout(root);privateDirectory(root);
 const file=path.join(root,'connection.json');
 if(!fs.lstatSync(file,{throwIfNoEntry:false}))throw new BridgeError('BRIDGE_SETUP_REQUIRED');
 let value:unknown;
 try{value=JSON.parse(privateRead(file));}catch{throw new BridgeError('BRIDGE_STATE_INVALID');}
 if(typeof value!=='object'||value===null||
   !exactKeys(value,['version','token','port','publicKey','extensionId','extensionDirectory','origin','uuid','gecko'])||
   !validState(value as Record<string,unknown>))throw new BridgeError('BRIDGE_STATE_INVALID');
 const s=value as unknown as FormerConnection;
 return {version:s.version,token:s.token,port:s.port,publicKey:s.publicKey,extensionId:s.extensionId,extensionDirectory:s.extensionDirectory,origin:s.origin};
}
