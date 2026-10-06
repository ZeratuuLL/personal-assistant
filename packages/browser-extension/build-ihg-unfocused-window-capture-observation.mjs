// Developer-only bundle; ordinary build/install commands do not include it.
import {build} from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'),output=path.join(root,'dist/hotel-ihg-unfocused-window-capture');
fs.rmSync(output,{recursive:true,force:true});fs.mkdirSync(output,{recursive:true});
await build({entryPoints:[path.join(root,'scripts/hotel-observation/ihg-unfocused-window-capture-worker.ts')],outfile:path.join(output,'worker.js'),bundle:true,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent'});
await build({entryPoints:[path.join(root,'packages/browser-extension/src/hotel/ihg-document-capture-entry.ts')],outfile:path.join(output,'ihg-document-capture-main.js'),bundle:true,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent'});
console.log('Temporary IHG unfocused-window document-start capture built; no installation or browser action.');
