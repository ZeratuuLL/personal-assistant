import path from 'node:path';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'),output=path.join(root,'dist/hotel-ihg-request-contract');
fs.mkdirSync(output,{recursive:true});
await build({entryPoints:[path.join(root,'scripts/hotel-observation/ihg-request-contract-worker.ts')],outfile:path.join(output,'worker.js'),bundle:true,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent'});
await build({entryPoints:[path.join(root,'packages/browser-extension/src/hotel/ihg-request-contract-entry.ts')],outfile:path.join(output,'ihg-request-contract-main.js'),bundle:true,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent'});
console.log('Temporary IHG authenticated request-contract observer built; no installation or browser action.');
