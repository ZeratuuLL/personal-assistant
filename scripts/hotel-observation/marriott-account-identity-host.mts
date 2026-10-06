// One fixed developer diagnostic; requires a separately installed worker.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {parseArgs} from 'node:util';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {WebSocketServer,WebSocket} from 'ws';
import {pointsObservationFailure} from './marriott-points-observation-host-failure.js';
import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import {Sessions,validate} from '../../packages/hotel-harness/src/session.js';
import {readHotelDevelopmentConnection} from '../../packages/hotel-harness/src/browser-connection.js';
import {validMarriottAccountIdentityRequest,validMarriottAccountIdentityResult,type MarriottAccountIdentityResult} from './marriott-account-identity-protocol.js';

async function main(){
 if(process.env.HOTEL_DEV_OBSERVATION!=='1')throw Error('Developer diagnostic opt-in required');
 const {values,tokens}=parseArgs({strict:true,allowPositionals:false,tokens:true,options:{profile:{type:'string'},'connection-source':{type:'string'},'connection-profile':{type:'string'},salt:{type:'string'},output:{type:'string'}}});
 const names=tokens.filter(token=>token.kind==='option').map(token=>token.name);
 if(new Set(names).size!==names.length||values['connection-source']!=='hilton'||!values.profile||!values['connection-profile']||!values.salt||!values.output||!path.isAbsolute(values.output))throw Error('Invalid probe arguments');
 validate('marriott',values.profile);validate('hilton',values['connection-profile']);
 const request={source:'marriott' as const,profile:values.profile,salt:values.salt},id=randomBytes(16).toString('hex');
 if(!validMarriottAccountIdentityRequest({...request,nonce:id}))throw Error('Invalid Marriott account identity request');
 const output=values.output,fd=fs.openSync(output,'wx',0o600),sessions=new Sessions();
 try{await sessions.locked('marriott',values.profile,async()=>sessions.locked('hilton',values['connection-profile']!,async directory=>{
  const connection=readHotelDevelopmentConnection(directory,'hilton',values['connection-profile']!);
  const server=http.createServer((req,res)=>{req.resume();res.writeHead(404,{'Cache-Control':'no-store'});res.end();});
  const peers=new WebSocketServer({noServer:true,maxPayload:65536});
  let peer:WebSocket|undefined,started=false,finished=false,watchdog:ReturnType<typeof setTimeout>;
  let resolveResult!:(value:MarriottAccountIdentityResult)=>void,rejectResult!:(error:Error)=>void,failedObservation:MarriottAccountIdentityResult|undefined;
  const result=new Promise<MarriottAccountIdentityResult>((resolve,reject)=>{resolveResult=resolve;rejectResult=reject;});void result.catch(()=>{});
  const terminal=pointsObservationFailure({active:()=>started,cancel:()=>{if(peer?.readyState===WebSocket.OPEN)peer.send(JSON.stringify({type:'probe-cancel'}));},reject:error=>{if(!finished){finished=true;rejectResult(error);}}});
  const fail=(reason:string)=>{if(!finished)terminal.fail(reason);};const cancel=()=>fail('Probe cancelled; no observation accepted.');
  server.on('upgrade',(req,socket,head)=>{
   if(finished||terminal.failing||req.url!=='/browser'||req.headers.host!=='127.0.0.1:'+connection.port||req.headers.origin!=='chrome-extension://'+connection.extensionId){socket.destroy();return;}
   peers.handleUpgrade(req,socket,head,ws=>peers.emit('connection',ws));
  });
  peers.on('connection',(ws:WebSocket)=>{
   let authenticated=false;const helloTimer=setTimeout(()=>ws.terminate(),3000);
   ws.on('error',()=>{if(peer===ws)fail('Diagnostic connection failed');});ws.on('close',()=>{clearTimeout(helloTimer);if(peer===ws&&!finished)fail('Diagnostic connection lost');});
   ws.on('message',raw=>{
    let value:unknown;try{value=JSON.parse(raw.toString());}catch{if(peer===ws)fail('Invalid diagnostic response');ws.terminate();return;}
    if(finished){ws.terminate();return;}
    if(!authenticated){
     if(peer||terminal.failing||!exactKeys(value,['type','version','token'])||value.type!=='marriott-account-identity-hello'||value.version!==1||typeof value.token!=='string'||!/^[a-f0-9]{64}$/.test(value.token)||!timingSafeEqual(Buffer.from(value.token),Buffer.from(connection.token))){ws.terminate();return;}
     authenticated=true;clearTimeout(helloTimer);peer=ws;started=true;ws.send(JSON.stringify({type:'probe-ready'}));ws.send(JSON.stringify({type:'probe-run',id,...request}));return;
    }
    if(peer!==ws)return;if(exactKeys(value,['type'])&&value.type==='probe-ping')return;
    if(exactKeys(value,['type','id','result'])&&value.type==='probe-result'&&value.id===id&&validMarriottAccountIdentityResult(value.result,request)){
     if(terminal.failing)failedObservation=value.result;if(terminal.acknowledge(value.result.cleanupComplete))return;
     if(!finished){finished=true;resolveResult(value.result);}return;
    }
    fail('Invalid diagnostic response');
   });
  });
  process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
  try{
   await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(connection.port,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});});
   watchdog=setTimeout(()=>fail('Probe watchdog expired; no observation accepted.'),80000);console.log('Marriott account identity host ready.');
   const observation=await result;fs.writeSync(fd,JSON.stringify(observation,null,2)+'\n');
   console.log(`Marriott account identity: ${observation.outcome}; cleanup ${observation.cleanupComplete?'confirmed':'unconfirmed'}. Artifact: ${output}`);
   if(observation.outcome!=='stable-unique'||!observation.cleanupComplete)process.exitCode=1;
  }catch(error){
   if(failedObservation)fs.writeSync(fd,JSON.stringify(failedObservation,null,2)+'\n');
   console.error(`Observation failed; cleanup ${failedObservation?.cleanupComplete?'confirmed':'unconfirmed'}; ${failedObservation?'validated snapshot retained as diagnostics only':'no validated snapshot'}.`);process.exitCode=1;throw error;
  }finally{
   finished=true;clearTimeout(watchdog!);terminal.dispose();process.removeListener('SIGINT',cancel);process.removeListener('SIGTERM',cancel);
   for(const ws of peers.clients)ws.terminate();await new Promise<void>(resolve=>peers.close(()=>resolve()));if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
 }));}finally{fs.closeSync(fd);}
}
main().catch(error=>{console.error(error instanceof Error?error.message:'Marriott account identity probe failed');process.exitCode=1;});
