import {parseArgs} from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomBytes} from 'node:crypto';
import {investigateMarriottDirectResults} from '../../packages/hotel-harness/src/marriott-direct-results.js';
import {HotelError} from '../../packages/hotel-harness/src/errors.js';
try{
 const {values,tokens}=parseArgs({strict:true,allowPositionals:false,tokens:true,options:{source:{type:'string'},profile:{type:'string'},'connection-source':{type:'string'},'connection-profile':{type:'string'},destination:{type:'string'},'check-in':{type:'string'},'check-out':{type:'string'},adults:{type:'string'},'scan-limit':{type:'string'}}});
 if(tokens.length!==8+(values['scan-limit']!==undefined?1:0)||Object.keys(values).length!==tokens.length||Object.values(values).some(value=>!value)||! /^[1-4]$/.test(values.adults??'')||values['scan-limit']!==undefined&&!/^(?:[1-9]|[1-3][0-9]|40)$/.test(values['scan-limit']))throw new HotelError('INVALID_MARRIOTT_DIRECT_RESULTS_INPUT');
 const result=await investigateMarriottDirectResults(values.source!,values.profile!,{destination:values.destination!,checkIn:values['check-in']!,checkOut:values['check-out']!,adults:Number(values.adults)},{source:values['connection-source']!,profile:values['connection-profile']!},{...(values['scan-limit']!==undefined?{scanLimit:Number(values['scan-limit'])}:{})});
 const directory=path.join(os.tmpdir(),'hotel-dev-observations');fs.mkdirSync(directory,{recursive:true,mode:0o700});
 const stat=fs.lstatSync(directory);if(!stat.isDirectory()||stat.isSymbolicLink()||(process.getuid&&stat.uid!==process.getuid())||(stat.mode&0o077)!==0)throw new HotelError('HOTEL_BROWSER_STATE_INVALID');
 const file=path.join(directory,'marriott-direct-results-'+Date.now()+'-'+randomBytes(6).toString('hex')+'.json');fs.writeFileSync(file,JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});
 console.log('Marriott direct public results experiment: '+result.status+'. One room, zero children, cash only.\nSanitized observation: '+file);
 if(result.diagnostic)console.log('Stage: '+result.diagnostic.stage+'; elapsed '+result.diagnostic.elapsedMs+' ms (stage '+result.diagnostic.stageElapsedMs+' ms).');
 if(result.page)console.log('Rendered destination proof: '+(result.page.destinationProof??'not-checked')+'.');
 if(result.status==='ready'){console.log('Requested destination has normalized agreement in URL and rendered controls; requested dates and guests verified.');for(const property of result.page!.properties)console.log(property.name+': USD '+property.amount.toFixed(2)+' per room/night, from. Reference: '+property.reference);}
 else{console.log('No requested prices are claimed.');process.exitCode=1;}
 console.log('Developer experiment only; ordinary search acceptance, account identity, rate audience, final stay total, taxes, fees, room types and cancellation remain unverified.');
 if(result.status==='permission-required')console.error('Allow the Hotels extension access to www.marriott.com in the selected ordinary Chrome profile, then repeat this documented command.');
}catch(error){console.error(error instanceof HotelError?error.code+': '+error.message:'MARRIOTT_DIRECT_RESULTS_FAILED: Check the fixed arguments and private output directory.');process.exitCode=1;}
