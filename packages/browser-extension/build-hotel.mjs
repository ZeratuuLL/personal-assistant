import {build} from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ensureGenerated} from './generate-hotel-primitives.mjs';
const directory=path.dirname(fileURLToPath(import.meta.url));
ensureGenerated(); // injected connector primitives (primitives/generated/)
const output=path.resolve(directory,'../../dist/hotel-browser-extension');
fs.mkdirSync(output,{recursive:true});
const inventory=JSON.parse(fs.readFileSync(path.join(directory,'hotel-bundle.json'),'utf8'));
for(const [name,source] of Object.entries(inventory.scripts))await build({entryPoints:[path.join(directory,source)],outfile:path.join(output,name),bundle:true,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent'});
for(const [name,source] of Object.entries(inventory.assets))fs.copyFileSync(path.join(directory,source),path.join(output,name));
console.log('Hotel browser extension built.');
