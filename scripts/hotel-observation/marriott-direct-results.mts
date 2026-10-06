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
 if(result.diagnostic?.directSettling){const d=result.diagnostic.directSettling;console.log('Direct settling last observations: '+(d.lastState??'none')+'; iterations '+d.iterations+'. Observed durations: max read '+d.maxReadMs+' ms; max pause '+d.maxPauseMs+' ms.');}
 if(result.diagnostic?.priceRead){
  const d=result.diagnostic.priceRead;console.log('Price read last attempted phase: '+d.phase+'.');
  if(d.reason)console.log('Document check failure: '+d.reason+'.');
  if(d.pageRead){const p=d.pageRead;console.log('Unconfirmed reader diagnostic: '+p.status+'; parsed '+p.ratesParsed+'; candidates '+p.candidateCount+'; paired properties '+p.propertyCount+'; wait '+p.readiness.wait+' ('+p.readiness.waitMs+' ms). This is not an accepted price result.');}
  if(d.urlChange)console.log('URL difference: '+d.urlChange.kind+'; changed managed keys '+(d.urlChange.changedManagedKeys.join(', ')||'none')+'; added key count '+(d.urlChange.addedKeyCount??'unknown')+'; removed key count '+(d.urlChange.removedKeyCount??'unknown')+'.');
 }
 if(result.failureContext){const c=result.failureContext;console.log('Failure context: '+c.status+'.');if(c.status==='captured'){console.log('Context page state: '+c.page.state+'.');const l=c.page.evidence?.layout;if(l)console.log('Context layout: '+l.totalElements+' elements; '+l.nativeControls+' native controls; '+l.visibleNativeControls+' visible; '+l.openShadowHosts+' open shadow hosts; '+l.frames+' frames.');}}
 if(result.page){const p=result.page,r=p.readiness;console.log('Rendered destination proof: '+(p.destinationProof??'not-checked')+'.');console.log('Readiness: '+r.destination+'; destination hint '+(r.destinationHint??'not-checked')+'; rate hint '+(r.rateHint??'not-checked')+'; wait '+r.wait+'; observed '+r.waitMs+' ms; collector passes '+r.passes+'.');console.log(p.ratesParsed?'Rate inventory parsed: '+p.candidateCount+' rate candidates; '+p.propertyCount+' paired properties.':'Rate inventory: not parsed; zero counters do not indicate no availability.');}
 if(result.status==='ready'){console.log('Requested destination has normalized agreement in URL and rendered controls; requested dates and guests verified.');for(const property of result.page!.properties)console.log(property.name+': USD '+property.amount.toFixed(2)+' per room/night, from. Reference: '+property.reference);}
 else{console.log('No requested prices are claimed.');process.exitCode=1;}
 console.log('Developer experiment only; ordinary search acceptance, account identity, rate audience, final stay total, taxes, fees, room types and cancellation remain unverified.');
 if(result.status==='permission-required')console.error('Allow the Hotels extension access to www.marriott.com in the selected ordinary Chrome profile, then repeat this documented command.');
}catch(error){console.error(error instanceof HotelError?error.code+': '+error.message:'MARRIOTT_DIRECT_RESULTS_FAILED: Check the fixed arguments and private output directory.');process.exitCode=1;}
