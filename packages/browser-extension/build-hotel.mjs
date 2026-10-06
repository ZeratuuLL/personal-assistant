import {build} from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const directory=path.dirname(fileURLToPath(import.meta.url));
const output=path.resolve(directory,'../../dist/hotel-browser-extension');
fs.mkdirSync(output,{recursive:true});
await build({entryPoints:[path.join(directory,'src/hotel/worker.ts')],outfile:path.join(output,'worker.js'),bundle:true,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent'});
await build({entryPoints:[path.join(directory,'src/hotel/bridge-wakeup-page.ts')],outfile:path.join(output,'bridge-wakeup.js'),bundle:true,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent'});
await build({entryPoints:[path.join(directory,'src/hotel/bridge-wakeup-worker.ts')],outfile:path.join(output,'bridge-wakeup-worker.js'),bundle:true,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent'});
// The IHG document-start diagnostic remains an unwired development scaffold.
// Do not ship its MAIN-world observer in the ordinary Hotels bundle.
fs.rmSync(path.join(output,'ihg-document-capture-main.js'),{force:true});
fs.copyFileSync(path.join(directory,'manifest.hotel.json'),path.join(output,'manifest.json'));
for(const name of ['reload.html','reload.js'])fs.copyFileSync(path.join(directory,'assets',name),path.join(output,name));
for(const name of ['connect.html','connect.js','sites.html','sites.js','bridge-wakeup.html'])fs.copyFileSync(path.join(directory,'assets/hotel',name),path.join(output,name));
console.log('Hotel browser extension built.');
