import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// The real CLI error path with only the search engine replaced: it throws the
// IHG HotelError whose step the environment supplies.
test('IHG search error output prints only a step matching the closed grammar',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ihg-cli-step-'));
 try{
  const outfile=path.join(root,'cli.mjs'),src=path.resolve('packages/hotel-harness/src');
  fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({name:'personal-assistant',type:'module'}));
  fs.symlinkSync(path.resolve('node_modules'),path.join(root,'node_modules'));
  await build({entryPoints:[path.join(src,'cli.ts')],outfile,bundle:true,platform:'node',format:'esm',external:['playwright-core','ws'],logLevel:'silent',plugins:[{name:'synthetic-search',setup(b){
   b.onResolve({filter:/\/search\.js$/},args=>path.resolve(args.resolveDir,args.path)===path.join(src,'search.js')?{path:'search',namespace:'fixture'}:undefined);
   b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`import {HotelError} from ${JSON.stringify(path.join(src,'errors.ts'))};
    export async function searchHotels(){throw new HotelError(process.env.SYNTHETIC_CODE,process.env.SYNTHETIC_STEP);}
    export function hotelJSON(){} export function renderHotels(){} export function renderScanCoverage(){return '';} export function hotelQuoteCapture(){return '';}`,loader:'js',resolveDir:path.resolve('.')}));
  }}]});
  const run=(code:string,step:string)=>{
   const home=fs.mkdtempSync(path.join(root,'home-'));
   const child=spawnSync(process.execPath,[outfile,'search','--source','ihg','--profile','synthetic','--destination','Tampa, FL','--check-in','2099-11-04','--check-out','2099-11-06','--adults','2'],{encoding:'utf8',timeout:10000,env:{...process.env,HOME:home,TMPDIR:home,SYNTHETIC_CODE:code,SYNTHETIC_STEP:step}});
   assert.equal(child.status,1,child.stderr);
   return child.stderr.split('\n')[0]!;
  };
  assert.match(run('SITE_CHANGED','ihg-catalog-destination-request-code-document-changed'),/^IHG SITE_CHANGED: .* Stage: catalog-destination-request\. Step: ihg-catalog-destination-request-code-document-changed\.$/);
  assert.match(run('HOTEL_SEARCH_TIMEOUT','ihg-destination-clarify-at-tab-wait-code-timeout'),/ Stage: destination-clarify\. Step: ihg-destination-clarify-at-tab-wait-code-timeout\.$/);
  assert.match(run('SITE_CHANGED','ihg-results-shape'),/ Stage: results-shape\.$/);
  for(const step of ['ihg-catalog-destination-request-code-secret','ihg-destination-clarify-at-tab-wait-code-timeout-Tampa','ihg-catalog-destination-request-code-https://x'])
   assert.doesNotMatch(run('SITE_CHANGED',step),/Stage:|Step:|secret|Tampa|https:/,step);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
