import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ensureGenerated} from './generate-hotel-primitives.mjs';
import {bundleHotelScript} from './hotel-build.mjs';
const directory=path.dirname(fileURLToPath(import.meta.url));
ensureGenerated(); // injected connector primitives (primitives/generated/)
const output=path.resolve(directory,'../../dist/hotel-browser-extension');
fs.mkdirSync(output,{recursive:true});
const inventory=JSON.parse(fs.readFileSync(path.join(directory,'hotel-bundle.json'),'utf8'));
// Every script, the packaged injections script included, through the one shared build helper (hotel-build.mjs).
for(const [name,source] of Object.entries(inventory.scripts))fs.writeFileSync(path.join(output,name),bundleHotelScript(path.join(directory,source)).text);
for(const [name,source] of Object.entries(inventory.assets))fs.copyFileSync(path.join(directory,source),path.join(output,name));
console.log('Hotel browser extension built.');
