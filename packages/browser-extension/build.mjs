import {build} from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const directory = path.dirname(fileURLToPath(import.meta.url));
const output = path.resolve(directory, '../../dist/browser-extension');
fs.mkdirSync(output, {recursive:true});
await build({entryPoints:[path.join(directory,'src/worker.ts')], outfile:path.join(output,'worker.js'), bundle:true,
  platform:'browser', format:'iife', target:'chrome120', logLevel:'silent'});
fs.copyFileSync(path.join(directory,'manifest.json'), path.join(output,'manifest.json'));
for (const name of ['reload.html','reload.js']) fs.copyFileSync(path.join(directory,'assets',name),path.join(output,name));
console.log('Browser extension built from repository source.');
