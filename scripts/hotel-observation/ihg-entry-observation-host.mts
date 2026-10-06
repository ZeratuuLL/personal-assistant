// One observation-only developer diagnostic. Requires a separately installed temporary worker.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {parseArgs} from 'node:util';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {WebSocketServer,WebSocket} from 'ws';
import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import {Sessions,validate} from '../../packages/hotel-harness/src/session.js';
import {readBoundIhgOrdinaryConnection} from '../../packages/hotel-harness/src/ihg-browser-account.js';
import {installationReplyMatches} from '../../packages/browser-extension/src/hotel/installation-protocol.js';
import {validIhgEntryObservationResult,type IhgEntryObservationResult} from './ihg-entry-observation-flow.js';

async function main(){
 if(process.env.HOTEL_DEV_OBSERVATION!=='1')throw Error('Developer diagnostic opt-in required');
 const {values,tokens}=parseArgs({strict:true,allowPositionals:false,tokens:true,options:{profile:{type:'string'},'connection-source':{type:'string'},'connection-profile':{type:'string'},output:{type:'string'}}});
 const names=tokens.filter(token=>token.kind==='option').map(token=>token.name);
 if(new Set(names).size!==names.length||values['connection-source']!=='hilton'||!values.profile||!values.output||!path.isAbsolute(values.output))throw Error('Invalid observation arguments');
 validate('ihg',values.profile);validate('hilton',values['connection-profile']);
 const request={source:'ihg' as const,profile:values.profile},id=randomBytes(16).toString('hex'),output=values.output;
 const fd=fs.openSync(output,'wx',0o600);
 try{await new Sessions().locked('hilton',values['connection-profile'],async()=>{
  const initial=readBoundIhgOrdinaryConnection(values.profile!);if(initial.route.transport.profile!==values['connection-profile'])throw Error('IHG route differs from selected connection');
  const {connection}=initial,installationNonce=randomBytes(16).toString('hex');
  const unchanged=()=>{if(JSON.stringify(readBoundIhgOrdinaryConnection(values.profile!))!==JSON.stringify(initial))throw Error('IHG connection changed');};
  const server=http.createServer((req,res)=>{req.resume();res.writeHead(404,{'Cache-Control':'no-store'});res.end();}),peers=new WebSocketServer({noServer:true,maxPayload:8192});
  let cancelledReason:string|null=null,peer:WebSocket|undefined,started=false,verified=false,finished=false,probeTimer:ReturnType<typeof setTimeout>|undefined,watchdog:ReturnType<typeof setTimeout>,hardStop:ReturnType<typeof setTimeout>|undefined;
  let resolveResult:(value:IhgEntryObservationResult)=>void,rejectResult:(error:Error)=>void;
  const result=new Promise<IhgEntryObservationResult>((resolve,reject)=>{resolveResult=resolve;rejectResult=reject;});void result.catch(()=>{});
  const fail=(reason:string)=>{if(!finished){finished=true;rejectResult(new Error(reason));}};
  const cancel=()=>{cancelledReason??='Observation cancelled or timed out';if(started&&peer?.readyState===WebSocket.OPEN){peer.send(JSON.stringify({type:'probe-cancel'}));if(!hardStop)hardStop=setTimeout(()=>fail('Observation cleanup acknowledgement unavailable'),10000);}else fail('Observation did not connect');};
  server.on('upgrade',(req,socket,head)=>{if(finished||req.url!=='/browser'||req.headers.host!=='127.0.0.1:'+connection.port||req.headers.origin!=='chrome-extension://'+connection.extensionId){socket.destroy();return;}peers.handleUpgrade(req,socket,head,ws=>peers.emit('connection',ws));});
  peers.on('connection',(ws:WebSocket)=>{
   let authenticated=false;const helloTimer=setTimeout(()=>ws.terminate(),3000);ws.on('error',()=>{});ws.on('close',()=>{clearTimeout(helloTimer);if(peer===ws&&!finished)fail('Observation connection lost; cleanup unconfirmed');});
   ws.on('message',raw=>{if(finished||cancelledReason&&!started)return;let value:unknown;try{value=JSON.parse(raw.toString());}catch{ws.terminate();return;}
    if(!authenticated){if(!exactKeys(value,['type','version','token'])||value.type!=='hotel-ihg-entry-observation-hello'||value.version!==1||typeof value.token!=='string'||!/^[a-f0-9]{64}$/.test(value.token)||!timingSafeEqual(Buffer.from(value.token),Buffer.from(connection.token))){ws.terminate();return;}authenticated=true;clearTimeout(helloTimer);if(peer){cancelledReason='Ambiguous Hotels installation';cancel();ws.terminate();return;}peer=ws;ws.send(JSON.stringify({type:'probe-ready'}));ws.send(JSON.stringify({type:'hotel-installation',id:installationNonce}));probeTimer=setTimeout(()=>fail('Installation verification unavailable'),3000);return;}
    if(peer!==ws)return;if(exactKeys(value,['type'])&&value.type==='probe-ping')return;
    if(!verified){if(!installationReplyMatches(value,installationNonce)||value.installationId!==initial.binding.installationId){fail('IHG installation differs; explicitly reattach first');return;}clearTimeout(probeTimer);try{unchanged();}catch{fail('IHG connection changed');return;}verified=true;started=true;ws.send(JSON.stringify({type:'probe-run',id,...request}));return;}
    if(exactKeys(value,['type','id','result'])&&value.type==='probe-result'&&value.id===id&&validIhgEntryObservationResult(value.result,request)){if(cancelledReason){fail(cancelledReason);return;}if(!finished){finished=true;resolveResult(value.result);}return;}fail('Invalid observation response; cleanup unconfirmed');
   });
  });
  process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
  try{await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(connection.port,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});});watchdog=setTimeout(cancel,25000);console.log('IHG entry observation host ready. Waiting for temporary worker.');const observation=await result;if(cancelledReason)throw Error(cancelledReason);unchanged();fs.writeSync(fd,JSON.stringify(observation,null,2)+'\n');console.log(`IHG entry observation: ${observation.reason}; cleanup ${observation.cleanupComplete?'confirmed':'unconfirmed'}. Artifact: ${output}`);if(observation.reason!=='stable-entry'||!observation.cleanupComplete)process.exitCode=1;
  }finally{finished=true;clearTimeout(watchdog!);clearTimeout(hardStop);clearTimeout(probeTimer);process.removeListener('SIGINT',cancel);process.removeListener('SIGTERM',cancel);for(const ws of peers.clients)ws.terminate();await new Promise<void>(resolve=>peers.close(()=>resolve()));if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));}
 });}finally{fs.closeSync(fd);}
}
main().catch(error=>{console.error(error instanceof Error?error.message:'IHG entry observation failed');process.exitCode=1;});
