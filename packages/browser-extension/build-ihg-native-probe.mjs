// Developer-only bundle; ordinary build/install commands do not include it.
import {build} from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const output=path.join(root,'dist/hotel-ihg-native-probe');
fs.mkdirSync(output,{recursive:true});
await build({entryPoints:[path.join(root,'scripts/hotel-observation/ihg-native-probe-worker.ts')],outfile:path.join(output,'worker.js'),bundle:true,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent'});
console.log('Temporary IHG probe v7 built (explicit entry-diagnostic/autocomplete-diagnostic/direct-results-diagnostic/list-surface-diagnostic/native-query mode); no installation or browser action.');
