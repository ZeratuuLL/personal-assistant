import {build} from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.dirname(fileURLToPath(import.meta.url)),repo=path.resolve(root,'../..'),output=path.join(root,'dist/hotel-ihg-entry-observation');
fs.rmSync(output,{recursive:true,force:true});fs.mkdirSync(output,{recursive:true});
await build({entryPoints:[path.join(repo,'scripts/hotel-observation/ihg-entry-observation-worker.ts')],bundle:true,format:'iife',platform:'browser',target:'chrome120',outfile:path.join(output,'worker.js'),logLevel:'warning'});
for(const name of ['manifest.hotel.json'])fs.copyFileSync(path.join(root,name),path.join(output,name==='manifest.hotel.json'?'manifest.json':name));
const manifest=JSON.parse(fs.readFileSync(path.join(output,'manifest.json'),'utf8'));manifest.version='0.1.93';manifest.background={service_worker:'worker.js'};fs.writeFileSync(path.join(output,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
