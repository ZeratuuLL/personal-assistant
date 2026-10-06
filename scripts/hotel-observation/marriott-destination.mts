import {parseArgs} from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomBytes} from 'node:crypto';
import {observeMarriottDestination} from '../../packages/hotel-harness/src/marriott-destination.js';
import {HotelError} from '../../packages/hotel-harness/src/errors.js';
try{
 const {values,tokens}=parseArgs({strict:true,allowPositionals:false,tokens:true,options:{source:{type:'string'},profile:{type:'string'},'connection-source':{type:'string'},'connection-profile':{type:'string'},destination:{type:'string'}}});
 if(tokens.length!==5||Object.keys(values).length!==5||Object.values(values).some(value=>!value))throw new HotelError('INVALID_MARRIOTT_DESTINATION_INPUT');
 const result=await observeMarriottDestination(values.source!,values.profile!,values.destination!,{source:values['connection-source']!,profile:values['connection-profile']!});
 const directory=path.join(os.tmpdir(),'hotel-dev-observations');fs.mkdirSync(directory,{recursive:true,mode:0o700});
 const stat=fs.lstatSync(directory);if(!stat.isDirectory()||stat.isSymbolicLink()||(process.getuid&&stat.uid!==process.getuid())||(stat.mode&0o077)!==0)throw new HotelError('HOTEL_BROWSER_STATE_INVALID');
 const file=path.join(directory,'marriott-destination-'+Date.now()+'-'+randomBytes(6).toString('hex')+'.json');
 fs.writeFileSync(file,JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});
 const diagnostic=result.diagnostic?` Diagnostic: ${result.diagnostic.stage}/${result.diagnostic.reason}.`:'';
 console.log(`Marriott destination observation: ${result.outcome} at ${result.phase}.${diagnostic} Unverified browser context; not an account check or price quote.\nSanitized observation: ${file}`);
 if(result.outcome==='permission-required')console.error('Allow www.marriott.com: click the Personal Assistant — Hotels extension icon, then Allow Marriott. Repeat this command after Chrome grants site access.');
 if(result.evidence){const e=result.evidence;console.log(`Public booking structure: scope ${e.scopeStatus}; ${e.formControls.length} form controls; ${e.relationships.length} relationship attributes; ${e.catalogCount} referenced catalogs; ${e.candidates.length} candidate controls; ${e.options.length} catalog options. No query acceptance, selection, calendar, account or prices verified.`);if(!e.options.length)console.log('No exportable catalog options found; candidate controls are not verified destination suggestions.');}
 if(result.failureContext){
  const context=result.failureContext;console.log(`Same-page context: ${context.status}. Original failure preserved.`);
  if(context.status==='captured'&&context.page){
   console.log(`Public page state: ${context.page.state}.`);
   const entry=context.page.evidence;
   if(entry){
    if(entry.composition){const d=entry.composition.document;console.log(`Document: ${d.pathClass}; navigation ${d.navigationType??'unavailable'}; redirects ${d.redirectCount??'unavailable'}; HTTP ${d.responseStatus??'unavailable'}; transfer ${d.transfer??'unavailable'}. Navigation describes initial loading; path class describes the current document URL.`);}
    console.log(`Public controls: ${entry.controls.length}; elements: ${entry.layout?.totalElements??'unavailable'}; frames: ${entry.layout?.frames??'unavailable'}.`);
    for(const row of entry.pageText??[])console.log(`Public ${row.kind}${row.kind==='title'?' (document metadata)':''}: ${row.text}`);
    for(const frame of entry.diagnostics?.frames??[])console.log(`Frame declaration: ${frame.reason}; declared origin ${frame.origin??'unavailable'}.`);
   }
  }
 }
 if(result.outcome!=='catalog'&&result.outcome!=='structure')process.exitCode=1;
}catch(error){console.error(error instanceof HotelError?`${error.code}: ${error.message}`:'MARRIOTT_DESTINATION_FAILED: Check the fixed arguments and private output directory.');process.exitCode=1;}
