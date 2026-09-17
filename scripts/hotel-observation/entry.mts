import {parseArgs} from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomBytes} from 'node:crypto';
import {discoverHotelEntry} from '../../packages/hotel-harness/src/hotel-discovery.js';
import {HotelError} from '../../packages/hotel-harness/src/errors.js';
try{
 const {values,tokens}=parseArgs({tokens:true,strict:true,allowPositionals:false,options:{source:{type:'string'},profile:{type:'string'},'connection-source':{type:'string'},'connection-profile':{type:'string'},'active-tab-check':{type:'boolean'},'tab-id':{type:'string'}}});
 const names=tokens.filter(token=>token.kind==='option').map(token=>token.name);
 if(new Set(names).size!==names.length||['source','profile','connection-source','connection-profile'].some(name=>!values[name as keyof typeof values])||values['active-tab-check']&&values.source!=='hyatt'||values['tab-id']!==undefined&&(!['marriott','hyatt'].includes(values.source!)||values['active-tab-check']||!/^[1-9][0-9]{0,9}$/.test(values['tab-id'])||Number(values['tab-id'])>2147483647))throw new HotelError('INVALID_SEARCH','hotel-entry-discovery-input');
 const result=await discoverHotelEntry(values.source!,values.profile!,{source:values['connection-source']!,profile:values['connection-profile']!},{activeTabCheck:values['active-tab-check'],...(values['tab-id']!==undefined?{existingTabId:Number(values['tab-id'])}:{})});
 const directory=path.join(os.tmpdir(),'hotel-dev-observations');fs.mkdirSync(directory,{recursive:true,mode:0o700});
 const stat=fs.lstatSync(directory);if(!stat.isDirectory()||stat.isSymbolicLink()||(process.getuid&&stat.uid!==process.getuid())||(stat.mode&0o077)!==0)throw new HotelError('HOTEL_BROWSER_STATE_INVALID');
 const file=path.join(directory,result.source+'-entry-'+Date.now()+'-'+randomBytes(6).toString('hex')+'.json');
 fs.writeFileSync(file,JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});
 console.log(`Hotel entry discovery: ${result.source} ${result.outcome} at ${result.phase}. Unverified browser context; not an account check or price quote.\nSanitized observation: ${file}`);
 if(result.inspection==='existing-tab'){
  console.log(`Read-only inspection of the selected existing ${result.source==='marriott'?'Marriott':'Hyatt'} document. The tool did not navigate, activate or close the selected tab.`);
  const evidence=result.evidence;
  if(evidence){
   console.log(`Public controls: ${evidence.controls.length} (${evidence.controls.filter(control=>control.relevance==='search').length} search-related).`);
   for(const control of evidence.controls.slice(0,8))console.log(`  ${control.tag}${control.type?' ('+control.type+')':''}: ${control.label??control.name??control.id??control.role??'unlabeled'} [${control.relevance}]`);
   if(evidence.controls.length>8)console.log(`  ${evidence.controls.length-8} more controls in the sanitized observation.`);
   if(evidence.layout){const layout=evidence.layout;console.log(`Layout: ${layout.totalElements} elements; ${layout.nativeControls} native controls, ${layout.visibleNativeControls} visible; ${layout.authExcludedControls} excluded for private context; ${layout.openShadowHosts} open shadow hosts; ${layout.frames} frame declarations.`);}
   for(const row of evidence.pageText??[])console.log(`Public ${row.kind}${row.kind==='title'?' (document metadata)':''}: ${row.text}`);
   for(const frame of evidence.diagnostics?.frames??[])console.log(`Frame declaration: ${frame.reason}${frame.origin?'; declared origin: '+frame.origin:''}.`);
  }
  if(result.outcome==='site-changed')console.error('The selected document was unavailable or changed; no replacement was opened.');
  if(result.outcome==='network-error')console.error('Chrome could not read the selected tab. Check that the same page is still open in the connected Chrome profile; this result does not require another login.');
 }
 if(result.comparison)console.log(`Tab comparison: ${result.comparison.before.visibility} -> ${result.comparison.afterVisibility}; search controls ${result.comparison.before.searchControls} -> ${result.evidence?.controls.filter(control=>control.relevance==='search').length??0}; prior-tab restoration: ${result.comparison.restoration}. Diagnostic only; timing and hydration may affect the result.`);
 if(result.outcome==='activation-unavailable')console.error('No unique prior active tab was available in the same Chrome window; no tab was selected. Keep an ordinary tab open alongside the test connection.');
 if(result.outcome==='permission-required')console.error(`Allow ${result.source==='marriott'?'www.marriott.com':'www.hyatt.com'}: click the Personal Assistant — Hotels extension icon, then Allow ${result.source==='marriott'?'Marriott':'Hyatt'}. Repeat this command after Chrome grants site access.`);
 if(result.outcome==='entry-unrecognized')console.error('The inspected page exposed no supported search metadata. It is not evidence of hotel availability or a provider refusal.');
 if(result.outcome!=='ready')process.exitCode=1;
}catch(error){console.error(error instanceof HotelError?`${error.code}: ${error.message}`:'HOTEL_DISCOVERY_FAILED: Check the fixed arguments and private output directory.');process.exitCode=1;}
