import {parseArgs} from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {readHotelStaticCache} from '../../packages/hotel-harness/src/hotel-static-cache.js';
import {staticCacheConfigurations} from '../../packages/browser-extension/src/hotel/static-cache-protocol.js';
import {HotelError} from '../../packages/hotel-harness/src/errors.js';
try{
 const {values,tokens}=parseArgs({strict:true,allowPositionals:false,tokens:true,options:{source:{type:'string'},profile:{type:'string'},'connection-profile':{type:'string'}}});
 const source=values.source??'hyatt';
 const flags=tokens.filter(token=>token.kind==='option').map(token=>token.name);
 if(new Set(flags).size!==flags.length||!values.profile||!values['connection-profile']||(source!=='hyatt'&&source!=='marriott'))throw new HotelError('INVALID_SEARCH','hotel-static-cache-input');
 const result=await readHotelStaticCache(source,values.profile,values['connection-profile']);
 const parent=path.join(os.tmpdir(),'hotel-dev-observations');fs.mkdirSync(parent,{recursive:true,mode:0o700});
 const stat=fs.lstatSync(parent);if(!stat.isDirectory()||stat.isSymbolicLink()||(process.getuid&&stat.uid!==process.getuid())||(stat.mode&0o077)!==0)throw new HotelError('HOTEL_BROWSER_STATE_INVALID');
 const directory=fs.mkdtempSync(path.join(parent,source+'-static-'));fs.chmodSync(directory,0o700);
 const files=result.files.map(file=>{
  if(file.status!=='cached')return {source,url:file.url,status:file.status,bytes:0,sha256:null};
  const bytes=Buffer.from(file.body!,'base64'),name=path.basename(new URL(file.url).pathname);
  fs.writeFileSync(path.join(directory,name),bytes,{flag:'wx',mode:0o600});
  return {source,url:file.url,status:file.status,mime:file.mime,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),file:name};
 });
 const {files:_bodies,...metadata}=result;
 fs.writeFileSync(path.join(directory,'manifest.json'),JSON.stringify({...metadata,files},null,2)+'\n',{flag:'wx',mode:0o600});
 const count=files.filter(file=>file.status==='cached').length;
 console.log(`${source==='hyatt'?'Hyatt':'Marriott'} static cache: ${result.outcome}; ${count}/${staticCacheConfigurations[source].urls.length} public modules read. No account or hotel-price verification.\nPrivate code evidence: ${directory}`);
 if(result.outcome!=='ready'||count===0)process.exitCode=1;
}catch(error){console.error(error instanceof HotelError?error.code==='INVALID_SEARCH'?'INVALID_SEARCH: Set HOTEL_DEV_OBSERVATION=1 and use [--source hyatt|marriott] --profile PROFILE --connection-profile INSTALLED_PROFILE.':`${error.code}: ${error.message}`:'HOTEL_STATIC_CACHE_FAILED: Check the fixed arguments and private output directory.');process.exitCode=1;}
