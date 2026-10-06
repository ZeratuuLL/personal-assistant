// One developer diagnostic. Requires a separately installed temporary worker.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {parseArgs} from 'node:util';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {WebSocketServer,WebSocket} from 'ws';
import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import {validHyattPublicQuery} from '../../packages/browser-extension/src/hotel/hyatt-public-query.js';
import {Sessions,validate} from '../../packages/hotel-harness/src/session.js';
import {readHotelDevelopmentConnection} from '../../packages/hotel-harness/src/browser-connection.js';
import {validPublicAssetsCacheResult,type PublicAssetsCacheResult} from './public-assets-cache-flow.js';
async function main(){
 if(process.env.HOTEL_DEV_OBSERVATION!=='1')throw Error('Developer diagnostic opt-in required');
 const {values,tokens}=parseArgs({strict:true,allowPositionals:false,tokens:true,options:{profile:{type:'string'},'connection-source':{type:'string'},'connection-profile':{type:'string'},destination:{type:'string'},'check-in':{type:'string'},'check-out':{type:'string'},adults:{type:'string'},output:{type:'string'}}});
 const names=tokens.filter(t=>t.kind==='option').map(t=>t.name);
 if(new Set(names).size!==names.length||values['connection-source']!=='hilton'||!values.profile||!values.output||!path.isAbsolute(values.output)||! /^[1-4]$/.test(values.adults??''))throw Error('Invalid probe arguments');
 validate('hyatt',values.profile);validate('hilton',values['connection-profile']);
 const query={destination:values.destination,checkIn:values['check-in'],checkOut:values['check-out'],adults:Number(values.adults)};
 if(!validHyattPublicQuery(query))throw Error('Invalid Hyatt query');
 const request={source:'hyatt' as const,profile:values.profile,query},id=randomBytes(16).toString('hex');
 const output=values.output;
 // Reserve a new private artifact before opening any connection.
 const fd=fs.openSync(output,'wx',0o600);
 try{await new Sessions().locked('hilton',values['connection-profile'],async directory=>{
  const connection=readHotelDevelopmentConnection(directory,'hilton',values['connection-profile']!);
  const server=http.createServer((req,res)=>{req.resume();res.writeHead(404,{'Cache-Control':'no-store'});res.end();});
  const peers=new WebSocketServer({noServer:true,maxPayload:6*1024*1024});
  let peer:WebSocket|undefined,started=false,finished=false,watchdog:ReturnType<typeof setTimeout>,hardStop:ReturnType<typeof setTimeout>|undefined;
  let resolveResult:(value:PublicAssetsCacheResult)=>void,rejectResult:(error:Error)=>void;
  const result=new Promise<PublicAssetsCacheResult>((resolve,reject)=>{resolveResult=resolve;rejectResult=reject;});
  void result.catch(()=>{}); // Cancellation can arrive while listen is still settling.
  const fail=(reason:string)=>{if(!finished){finished=true;rejectResult(new Error(reason));}};
  const cancel=()=>{if(started&&peer?.readyState===WebSocket.OPEN){peer.send(JSON.stringify({type:'probe-cancel'}));if(!hardStop)hardStop=setTimeout(()=>fail('Probe cleanup acknowledgement unavailable'),10000);}else fail('Probe did not connect');};
  server.on('upgrade',(req,socket,head)=>{
   if(finished||req.url!=='/browser'||req.headers.host!=='127.0.0.1:'+connection.port||req.headers.origin!=='chrome-extension://'+connection.extensionId){socket.destroy();return;}
   peers.handleUpgrade(req,socket,head,ws=>peers.emit('connection',ws));
  });
  peers.on('connection',(ws:WebSocket)=>{
   let authenticated=false;const helloTimer=setTimeout(()=>ws.terminate(),3000);
   ws.on('error',()=>{});ws.on('close',()=>{clearTimeout(helloTimer);if(peer===ws&&!finished)fail('Diagnostic connection lost; cleanup unconfirmed');});
   ws.on('message',raw=>{
    let value:unknown;try{value=JSON.parse(raw.toString());}catch{ws.terminate();return;}
    if(!authenticated){
     if(peer||!exactKeys(value,['type','version','token'])||value.type!=='hotel-public-assets-cache-hello'||value.version!==1||typeof value.token!=='string'||!/^[a-f0-9]{64}$/.test(value.token)||!timingSafeEqual(Buffer.from(value.token),Buffer.from(connection.token))){ws.terminate();return;}
     authenticated=true;clearTimeout(helloTimer);peer=ws;started=true;
     ws.send(JSON.stringify({type:'probe-ready'}));ws.send(JSON.stringify({type:'probe-run',id,...request}));return;
    }
    if(peer!==ws)return;
    if(exactKeys(value,['type'])&&value.type==='probe-ping')return;
    if(exactKeys(value,['type','id','result'])&&value.type==='probe-result'&&value.id===id&&validPublicAssetsCacheResult(value.result,request)){
     if(!finished){finished=true;resolveResult(value.result);}return;
    }
    fail('Invalid diagnostic response; cleanup unconfirmed');
   });
  });
  process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
  try{
   await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(connection.port,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});});
   watchdog=setTimeout(cancel,70000);console.log('Public asset cache host ready. Waiting for temporary worker.');
   const observation=await result;fs.writeSync(fd,JSON.stringify(observation,null,2)+'\n');
   console.log(`Public asset cache: ${observation.outcome}; cleanup ${observation.cleanupComplete?'confirmed':'unconfirmed'}. Artifact: ${output}`);
   if(observation.outcome!=='captured'||!observation.cleanupComplete)process.exitCode=1;
  }finally{
   finished=true;clearTimeout(watchdog!);clearTimeout(hardStop);process.removeListener('SIGINT',cancel);process.removeListener('SIGTERM',cancel);
   for(const ws of peers.clients)ws.terminate();await new Promise<void>(resolve=>peers.close(()=>resolve()));
   if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
 });}finally{fs.closeSync(fd);}
}
main().catch(error=>{console.error(error instanceof Error?error.message:'Public asset diagnostic failed');process.exitCode=1;});
