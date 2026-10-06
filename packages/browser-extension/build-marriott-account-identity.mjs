// Independent developer bundle; no installation, config writes or browser action.
import {build} from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const output=path.join(root,'dist/marriott-account-identity-observation');
fs.mkdirSync(output,{recursive:true});
await build({entryPoints:[path.join(root,'scripts/hotel-observation/marriott-account-identity-worker.ts')],outfile:path.join(output,'worker.js'),bundle:true,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent'});
console.log('Temporary Marriott account identity worker built; no installation or browser action.');
