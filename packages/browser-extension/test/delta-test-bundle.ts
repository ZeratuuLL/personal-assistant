import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {build} from 'esbuild';
// Disposable source build: regression tests never consume stale checkout dist.
export async function deltaTestBundle(root:string):Promise<string> {
 const bundle=path.join(root,'bundle');fs.mkdirSync(bundle);
 await build({entryPoints:[fileURLToPath(new URL('../src/worker.ts',import.meta.url))],outfile:path.join(bundle,'worker.js'),bundle:true,platform:'browser',format:'iife',target:'chrome120',define:{PA_FIREFOX:'false'},logLevel:'silent'});
 fs.copyFileSync(new URL('../manifest.json',import.meta.url),path.join(bundle,'manifest.json'));
 for(const file of ['reload.html','reload.js'])fs.copyFileSync(new URL('../assets/'+file,import.meta.url),path.join(bundle,file));
 return bundle;
}
