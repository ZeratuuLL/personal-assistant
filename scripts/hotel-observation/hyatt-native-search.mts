import {parseArgs} from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {investigateHyattNativeSearch} from '../../packages/hotel-harness/src/hyatt-native-search.js';
import {HotelError} from '../../packages/hotel-harness/src/errors.js';
try{
 const {values,tokens}=parseArgs({tokens:true,strict:true,allowPositionals:false,options:{source:{type:'string'},profile:{type:'string'},destination:{type:'string'},'connection-source':{type:'string'},'connection-profile':{type:'string'},'tab-id':{type:'string'}}});
 const names=tokens.filter(token=>token.kind==='option').map(token=>token.name),id=values['tab-id'];
 if(new Set(names).size!==names.length||['source','profile','destination','connection-source','connection-profile','tab-id'].some(name=>!values[name as keyof typeof values])||values.source!=='hyatt'||!id||!/^[1-9][0-9]{0,9}$/.test(id)||Number(id)>2147483647)throw new HotelError('INVALID_SEARCH','hyatt-native-search-input');
 const result=await investigateHyattNativeSearch(values.source!,values.profile!,values.destination!,{source:values['connection-source']!,profile:values['connection-profile']!},{existingTabId:Number(id)});
 const directory=path.join(os.tmpdir(),'hotel-dev-observations');fs.mkdirSync(directory,{recursive:true,mode:0o700});const stat=fs.lstatSync(directory);
 if(!stat.isDirectory()||stat.isSymbolicLink()||process.getuid&&stat.uid!==process.getuid()||(stat.mode&0o077)!==0)throw new HotelError('HOTEL_BROWSER_STATE_INVALID');
 const file=path.join(directory,'hyatt-native-'+Date.now()+'-'+randomBytes(6).toString('hex')+'.json');fs.writeFileSync(file,JSON.stringify(result,null,2)+'\n',{mode:0o600,flag:'wx'});
 console.log(`Hyatt native investigation: ${result.outcome} at ${result.phase}. Selection: ${result.selection?.provenance??'unresolved'}; submission: ${result.submission}; navigation: ${result.navigation}.\nSanitized observation: ${file}\nPublic form investigation; website-default dates. Requested dates, occupancy, account identity and prices are unverified.`);
 if(result.selection?.selectedLabel)console.log('Selected offered destination: '+result.selection.selectedLabel);
 for(const label of result.choices)console.log('Offered public choice: '+label);
 if(result.contract){console.log('Observed public path: '+result.contract.pathname);for(const row of result.contract.parameters)console.log(`  ${row.name}: ${row.kind}${row.value!==null?' = '+row.value:''}`);}
 for(const control of result.evidence?.controls??[])console.log('Public control: '+(control.label??control.role??control.name??control.id??'unlabeled'));
 if(result.diagnostic)console.error(`Native stage: ${result.diagnostic.stage}; reason: ${result.diagnostic.reason}; elapsed: ${result.diagnostic.elapsedMs} ms.`);
 if(result.diagnostic?.settlingState!==null&&result.diagnostic?.settlingState!==undefined)console.error('Last settling observation: '+result.diagnostic.settlingState+'.');
 if(result.outcome==='permission-required')console.error('Hyatt site access is currently absent for this profile. Click Personal Assistant — Hotels, then Allow Hyatt.');
 if(result.outcome!=='native-contract')process.exitCode=1;
}catch(error){console.error(error instanceof HotelError?`${error.code}: ${error.message}`:'HYATT_NATIVE_FAILED: Check the explicit source, destination, tab ID and private artifact directory.');process.exitCode=1;}
