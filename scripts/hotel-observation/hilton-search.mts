import {parseArgs} from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomBytes} from 'node:crypto';
import {observeHiltonSearch,HiltonObservationInputError} from '../../packages/hotel-harness/src/hilton-observation.js';
import {HotelError} from '../../packages/hotel-harness/src/errors.js';
try{
 const {values}=parseArgs({strict:true,allowPositionals:false,options:{source:{type:'string'},profile:{type:'string'},destination:{type:'string'},'check-in':{type:'string'},'check-out':{type:'string'}}});
 if(!values.source||!values.profile||!values.destination||!values['check-in']||!values['check-out'])throw new HiltonObservationInputError('INVALID_OBSERVATION_INPUT');
 const result=await observeHiltonSearch(values.source,values.profile,{destination:values.destination,checkIn:values['check-in'],checkOut:values['check-out']});
 const directory=path.join(os.tmpdir(),'hotel-dev-observations');
 fs.mkdirSync(directory,{recursive:true,mode:0o700});const stat=fs.lstatSync(directory);
 if(!stat.isDirectory()||stat.isSymbolicLink()||(process.getuid&&stat.uid!==process.getuid())||(stat.mode&0o077)!==0)throw new Error('private-output');
 const file=path.join(directory,'hilton-'+Date.now()+'-'+randomBytes(6).toString('hex')+'.json');
 fs.writeFileSync(file,JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});
 console.log(`Hilton developer evidence: ${result.outcome} at ${result.phase}${result.control?' ('+result.control+')':result.stage?' ('+result.stage+')':''}. This is not a hotel quote.\nSanitized observation: ${file}`);
 if(result.outcome!=='captured')process.exitCode=1;
}catch(error){
 if(error instanceof HotelError||error instanceof HiltonObservationInputError)console.error(`${error.code}: ${error.message}`);
 else console.error('OBSERVATION_FAILED: The developer observation did not return a usable result. Check its fixed arguments and private output directory.');
 process.exitCode=1;
}
