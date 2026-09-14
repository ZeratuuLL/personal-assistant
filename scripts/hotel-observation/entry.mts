import {parseArgs} from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomBytes} from 'node:crypto';
import {discoverHotelEntry} from '../../packages/hotel-harness/src/hotel-discovery.js';
import {HotelError} from '../../packages/hotel-harness/src/errors.js';
try{
 const {values}=parseArgs({strict:true,allowPositionals:false,options:{source:{type:'string'},profile:{type:'string'},'connection-source':{type:'string'},'connection-profile':{type:'string'}}});
 if(Object.values(values).length!==4||Object.values(values).some(value=>!value))throw new HotelError('INVALID_SEARCH','hotel-entry-discovery-input');
 const result=await discoverHotelEntry(values.source!,values.profile!,{source:values['connection-source']!,profile:values['connection-profile']!});
 const directory=path.join(os.tmpdir(),'hotel-dev-observations');fs.mkdirSync(directory,{recursive:true,mode:0o700});
 const stat=fs.lstatSync(directory);if(!stat.isDirectory()||stat.isSymbolicLink()||(process.getuid&&stat.uid!==process.getuid())||(stat.mode&0o077)!==0)throw new HotelError('HOTEL_BROWSER_STATE_INVALID');
 const file=path.join(directory,result.source+'-entry-'+Date.now()+'-'+randomBytes(6).toString('hex')+'.json');
 fs.writeFileSync(file,JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});
 console.log(`Hotel entry discovery: ${result.source} ${result.outcome} at ${result.phase}. Unverified browser context; not an account check or price quote.\nSanitized observation: ${file}`);
 if(result.outcome==='permission-required')console.error(`Allow ${result.source==='marriott'?'www.marriott.com':'www.hyatt.com'}: click the Personal Assistant — Hotels extension icon, then Allow ${result.source==='marriott'?'Marriott':'Hyatt'}. Repeat this command after Chrome grants site access.`);
 if(result.outcome==='entry-unrecognized')console.error('The loaded page exposed no supported search metadata. It is not evidence of hotel availability or a provider refusal.');
 if(result.outcome!=='ready')process.exitCode=1;
}catch(error){console.error(error instanceof HotelError?`${error.code}: ${error.message}`:'HOTEL_DISCOVERY_FAILED: Check the fixed arguments and private output directory.');process.exitCode=1;}
