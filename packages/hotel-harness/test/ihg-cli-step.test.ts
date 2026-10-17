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
   // The whole stderr: one error line, then only the diagnostic path line.
   const lines=child.stderr.split('\n');
   assert.equal(lines.length,3,child.stderr);
   assert.match(lines[1]!,/^Diagnostic: \S+diagnostic\.json$/);
   assert.equal(lines[2],'');
   return lines[0]!;
  };
  assert.match(run('SITE_CHANGED','ihg-catalog-destination-request-code-document-changed'),/^IHG SITE_CHANGED: .* Stage: catalog-destination-request\. Step: ihg-catalog-destination-request-code-document-changed\.$/);
  assert.match(run('HOTEL_SEARCH_TIMEOUT','ihg-destination-clarify-at-tab-wait-code-timeout'),/ Stage: destination-clarify\. Step: ihg-destination-clarify-at-tab-wait-code-timeout\.$/);
  assert.match(run('SITE_CHANGED','ihg-results-shape'),/ Stage: results-shape\.$/);
  // B3-I: the results-navigation acquisition exits, including the timing-dependent bare document-changed form.
  for(const exit of ['compare-different','unobserved-document-changed','unobserved-document-changed-absent','no-results-document-route','late'])
   assert.match(run('SITE_CHANGED','ihg-results-navigation-exit-'+exit),new RegExp(' Stage: results-navigation\\. Step: ihg-results-navigation-exit-'+exit+'\\.$'),exit);
  // ihg-rewrite-1: the classified document-changed refusal of a results read.
  // 2.7.1: then the original refusal's own class and pair facts, after the samples or without them.
  for(const step of ['ihg-property-projection-at-sdk-read-code-document-changed-url-different-tab-absent','ihg-results-request-code-document-changed-url-equal-tab-same',
   'ihg-catalog-destination-request-code-document-changed-url-different-tab-absent-class-added-key-added-only-yes-registered-same','ihg-catalog-destination-request-code-document-changed-class-removed-key-added-only-no-registered-same'])
   assert.ok(run('SITE_CHANGED',step).endsWith(' Step: '+step+'.'),step);
  // Destination ambiguity prints only the validated stage, never the raw step.
  const ambiguous=run('DESTINATION_AMBIGUOUS','ihg-destination-selection');
  assert.match(ambiguous,/ Stage: destination-selection\.$/);
  assert.equal(ambiguous.split('ihg-destination-selection').length,1,'the raw step is not appended');
  const tampered=['ihg-property-projection-at-sdk-read-code-document-changed-url-added-key-tab-same','ihg-catalog-destination-request-code-document-changed-class-added-key-added-only-yes-registered-same-Tampa','ihg-catalog-destination-request-code-document-changed-class-secret-added-only-yes-registered-same','ihg-property-projection-at-sdk-read-code-document-changed-url-different-tab-same-Tampa','ihg-results-navigation-exit-secret','ihg-results-navigation-exit-unobserved-document-changed-Tampa','ihg-results-navigation-exit-late-https://example.invalid/PrivateHotel?id=8675309','ihg-results-navigation-exit-compare-different\nInjected: CanaryCity','ihg-catalog-destination-request-code-secret','ihg-destination-clarify-at-tab-wait-code-timeout-Tampa','ihg-catalog-destination-request-code-https://x',
   'https://example.invalid/PrivateHotel?destination=CanaryCity&id=8675309','ihg-destination-selection-https://example.invalid/PrivateHotel?id=8675309','ihg-destination-selection\nInjected: CanaryCity'];
  for(const code of ['SITE_CHANGED','DESTINATION_AMBIGUOUS'])for(const step of tampered)
   assert.doesNotMatch(run(code,step),/Stage:|Step:|secret|Tampa|https:|example|PrivateHotel|CanaryCity|8675309|Injected/,code+' '+step);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
