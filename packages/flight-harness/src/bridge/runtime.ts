import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { projectRoot } from '../config.js';
import { profiles } from '../profile.js';
import { FlightError } from '../errors.js';
import { createBridgeHost } from './server.js';
import { pageSummary, type BridgeOperation } from './protocol.js';

interface Connection {token:string;port:number}
function privateDirectory(profile:string):string {
  const directory=path.join(profiles.require('united',profile),'.bridge');
  const stat=fs.lstatSync(directory,{throwIfNoEntry:false});
  if(stat&&(!stat.isDirectory()||stat.isSymbolicLink()))throw new FlightError('INVALID_INPUT');
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  fs.chmodSync(directory,0o700);
  return directory;
}
function readConnection(directory:string):Connection {
  const file=path.join(directory,'connection.json');
  try {
    if(fs.lstatSync(file).isSymbolicLink())throw Error();
    const v=JSON.parse(fs.readFileSync(file,'utf8'));
    if(!/^[a-f0-9]{64}$/.test(v.token)||!Number.isInteger(v.port)||v.port<1024||v.port>65535)throw Error();
    return {token:v.token,port:v.port};
  }catch{throw new FlightError('BROWSER_CONNECTION_REQUIRED');}
}
export async function bridgeRequest(profile:string,operation?:BridgeOperation) {
  const config=readConnection(privateDirectory(profile));
  try {
    const response=await fetch(`http://127.0.0.1:${config.port}/${operation?'command':'status'}`,{
      method:operation?'POST':'GET',headers:{Authorization:`Bearer ${config.token}`,'Content-Type':'application/json'},
      ...(operation?{body:JSON.stringify({operation})}:{}),signal:AbortSignal.timeout(35000),
    });
    const data=await response.json() as Record<string,unknown>;
    if(!response.ok) {
      if(data.error==='PROFILE_BUSY')throw new FlightError('PROFILE_BUSY');
      if(data.error==='SITE_CHANGED')throw new FlightError('SITE_CHANGED');
      throw new FlightError('BROWSER_CONNECTION_REQUIRED');
    }
    if(operation)return pageSummary(data);
    if(typeof data.connected!=='boolean')throw new FlightError('UNEXPECTED_RESPONSE');
    return {connected:data.connected};
  } catch(error) {
    if(error instanceof FlightError)throw error;
    throw new FlightError('BROWSER_CONNECTION_REQUIRED');
  }
}
export async function serveBridge(profile:string):Promise<void> {
  await profiles.withLock('united',profile,async()=>{
    const directory=privateDirectory(profile);
    let saved:Connection|undefined;
    if(fs.existsSync(path.join(directory,'connection.json')))saved=readConnection(directory);
    const token=saved?.token??randomBytes(32).toString('hex');
    const host=await createBridgeHost(token,saved?.port??0);
    try {
      fs.writeFileSync(path.join(directory,'connection.json'),JSON.stringify({token,port:host.port}),{mode:0o600});
      const extension=path.join(directory,'extension');
      const stat=fs.lstatSync(extension,{throwIfNoEntry:false});
      if(stat&&(!stat.isDirectory()||stat.isSymbolicLink()))throw new FlightError('INVALID_INPUT');
      fs.mkdirSync(extension,{recursive:true,mode:0o700});
      const write=(file:string,text:string)=>{
        const target=path.join(extension,file);
        if(fs.lstatSync(target,{throwIfNoEntry:false})?.isSymbolicLink())throw new FlightError('INVALID_INPUT');
        fs.writeFileSync(target,text,{mode:0o600});fs.chmodSync(target,0o600);
      };
      write('manifest.json',JSON.stringify({
        manifest_version:3,name:'Personal Assistant — United',version:'0.1.0',minimum_chrome_version:'116',
        description:'Connect only the United tab you select to your local flight tool.',
        permissions:['activeTab','scripting'],host_permissions:['http://127.0.0.1/*'],
        background:{service_worker:'worker.js'},action:{default_title:'Connect this United tab'},
      },null,2));
      write('config.js',`const BRIDGE = ${JSON.stringify({url:`ws://127.0.0.1:${host.port}/browser`,token})};\n`);
      for(const file of ['page.js','worker.js'])write(file,fs.readFileSync(path.join(projectRoot,'packages/flight-harness/extension',file),'utf8'));
      console.log(`United browser connection is running for profile '${profile}'.\nExtension folder: ${extension}\nIn Chrome, load this folder as an unpacked extension, then click its button on the United tab you want to connect.\nThe agent keeps this process running; no terminal action is needed from the user.`);
      await new Promise<void>(resolve=>{
        const done=()=>{process.off('SIGINT',done);process.off('SIGTERM',done);resolve();};
        process.once('SIGINT',done);process.once('SIGTERM',done);
      });
    } finally {await host.close();}
  });
}
