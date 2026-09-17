import {parseArgs} from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomBytes} from 'node:crypto';
import {submitMarriottNativeSearch} from '../../packages/hotel-harness/src/marriott-native-search.js';
import {HotelError} from '../../packages/hotel-harness/src/errors.js';
try{
 const {values,tokens}=parseArgs({strict:true,allowPositionals:false,tokens:true,options:{source:{type:'string'},profile:{type:'string'},'connection-source':{type:'string'},'connection-profile':{type:'string'},destination:{type:'string'},'option-label':{type:'string'},'tab-id':{type:'string'}}});
 if(tokens.length!==6+(values['tab-id']!==undefined?1:0)||Object.keys(values).length!==tokens.length||Object.values(values).some(value=>!value)||values['tab-id']!==undefined&&(!/^[1-9][0-9]{0,9}$/.test(values['tab-id'])||Number(values['tab-id'])>2147483647))throw new HotelError('INVALID_MARRIOTT_NATIVE_SEARCH_INPUT');
 const result=await submitMarriottNativeSearch(values.source!,values.profile!,values.destination!,values['option-label']!,{source:values['connection-source']!,profile:values['connection-profile']!},{...(values['tab-id']!==undefined?{existingTabId:Number(values['tab-id'])}:{})});
 const directory=path.join(os.tmpdir(),'hotel-dev-observations');fs.mkdirSync(directory,{recursive:true,mode:0o700});
 const stat=fs.lstatSync(directory);if(!stat.isDirectory()||stat.isSymbolicLink()||(process.getuid&&stat.uid!==process.getuid())||(stat.mode&0o077)!==0)throw new HotelError('HOTEL_BROWSER_STATE_INVALID');
 const file=path.join(directory,'marriott-native-search-'+Date.now()+'-'+randomBytes(6).toString('hex')+'.json');
 fs.writeFileSync(file,JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});
 console.log(`Marriott public native search: ${result.outcome} at ${result.phase}. Destination selection ${result.selectionVerified?'verified':'unverified'}; submission ${result.submission}; navigation ${result.navigation}.\nWebsite defaults only; requested stay, account and prices remain unverified.\nSanitized observation: ${file}`);
 if(result.inspection==='existing-tab')console.log('Explicit existing-tab search; the tool leaves that tab open.');
 if(result.selectionReason)console.log(`Selection reason: ${result.selectionReason}.`);
 if(result.selectionEvidence)console.log(`Post-click evidence: ${result.selectionEvidence.reason}${result.selectionEvidence.acceptedDestination!==null?'; accepted destination: '+result.selectionEvidence.acceptedDestination:''}.`);
 if(result.diagnostic)console.log(`Diagnostic: ${result.diagnostic.stage}/${result.diagnostic.reason}.`);
 if(result.contract){console.log(`Observed public pathname: ${result.contract.pathname}; ${result.contract.parameters.length} parameter names. Date values ${result.contract.dateValues}. This URL structure does not prove query acceptance.`);if(result.contract.dateValues==='unavailable')console.log('No permitted date value was observed in the bounded contract; dates may be encoded elsewhere.');}
 if(result.controls)console.log(`Unresolved public form: ${result.controls.length} bounded controls.`);
 if(result.failureContext){
  const context=result.failureContext;console.log(`Same-page readiness context: ${context.status}. Original failure preserved.`);
  if(context.status==='captured'&&context.page){
   console.log(`Public page state: ${context.page.state}.`);
   const entry=context.page.evidence;
   if(entry){
    console.log(`Public controls: ${entry.controls.length}; elements: ${entry.layout?.totalElements??'unavailable'}; frames: ${entry.layout?.frames??'unavailable'}. Counts do not establish the readiness failure's cause.`);
    for(const row of entry.pageText??[])console.log(`Public ${row.kind}${row.kind==='title'?' (document metadata)':''}: ${row.text}`);
   }
  }
 }
 if(result.submission==='unconfirmed')console.log('Submission acknowledgement unavailable: zero or one click may have occurred. It was not retried; navigation is observed separately.');
 if(result.outcome==='permission-required')console.error('Allow www.marriott.com: click the Personal Assistant — Hotels extension icon, then Allow Marriott. Repeat this command after Chrome grants site access.');
 if(!['url-contract','contract-unavailable','retained-form','selection-unverified'].includes(result.outcome))process.exitCode=1;
}catch(error){console.error(error instanceof HotelError?`${error.code}: ${error.message}`:'MARRIOTT_NATIVE_SEARCH_FAILED: Check the fixed arguments and private output directory.');process.exitCode=1;}
