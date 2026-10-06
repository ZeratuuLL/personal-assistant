import fs from 'node:fs';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {createHotelHost,type HotelHost} from '../../packages/browser-extension/src/hotel/host.js';
import {resultMatchesRequest,type HotelAccountRequest} from '../../packages/browser-extension/src/hotel/protocol.js';
import {readBoundHotelConnection} from '../../packages/hotel-harness/src/hotel-browser-state.js';
import {assertHotelSessionContext} from '../../packages/hotel-harness/src/hotel-session-preflight.js';
import {Sessions,validate} from '../../packages/hotel-harness/src/session.js';
import {HotelError} from '../../packages/hotel-harness/src/errors.js';

if(process.env.HOTEL_DEV_OBSERVATION!=='1')throw new HotelError('DEVELOPER_OBSERVATION_DISABLED');
const {values}=parseArgs({strict:true,allowPositionals:false,options:{profile:{type:'string'},output:{type:'string'}}});
if(!values.profile||!values.output||Object.keys(values).length!==2)throw new HotelError('INVALID_HILTON_OBSERVATION_INPUT');
validate('hilton',values.profile);
const output=values.output;
if(!path.isAbsolute(output)||fs.existsSync(output))throw new HotelError('INVALID_HILTON_OBSERVATION_OUTPUT');
const parent=path.dirname(output),parentStat=fs.lstatSync(parent,{throwIfNoEntry:false});
if(!parentStat?.isDirectory()||parentStat.isSymbolicLink())throw new HotelError('INVALID_HILTON_OBSERVATION_OUTPUT');

const controller=new AbortController(),interrupt=()=>controller.abort();
process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);
let host:HotelHost|undefined;
try{
 const sessions=new Sessions();
 await sessions.locked('hilton',values.profile,async directory=>{
  const bound=readBoundHotelConnection(directory,'hilton',values.profile!);
  const current=()=>readBoundHotelConnection(directory,'hilton',values.profile!);
  assertHotelSessionContext(values.profile!,bound,controller.signal,current);
  const request:HotelAccountRequest={source:'hilton',profile:values.profile!,action:'manual',expected:{salt:bound.binding.salt,identityDigest:bound.binding.identityDigest}};
  host=await createHotelHost(bound.connection);await host.wait(controller.signal);
  const result=await host.run(request,controller.signal,undefined,event=>{
   if(event==='login-required')console.error('Complete Hilton sign-in in the owned Chrome tab.');
  });
  assertHotelSessionContext(values.profile!,bound,controller.signal,current);
  if(!resultMatchesRequest(result,request)||!result.loginObservation)throw new HotelError('UNEXPECTED_RESPONSE');
  fs.writeFileSync(output,JSON.stringify({version:1,capturedAt:new Date().toISOString(),status:result.status,observation:result.loginObservation},null,2)+'\n',{flag:'wx',mode:0o600});
 });
 console.log('Hilton staged-login observation saved.');
}finally{
 await host?.close();
 process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);
}
