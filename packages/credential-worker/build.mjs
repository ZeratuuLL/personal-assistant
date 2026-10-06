import {build} from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const output=path.join(root,'dist','credential-worker');
const versionSource=fs.readFileSync(path.join(root,'packages/browser-extension/src/hotel/protocol-version.ts'),'utf8');
const versionMatch=versionSource.match(/^export const hotelProtocolVersion=(\d+);\s*$/);
if(!versionMatch)throw new Error('Invalid hotel protocol version source');
const hotelProtocol=Number(versionMatch[1]);
// Rebuild this generated directory so removed dependencies cannot linger.
fs.rmSync(output,{recursive:true,force:true});
fs.mkdirSync(output,{recursive:true});
await build({entryPoints:[path.join(root,'packages/credential-worker/src/entry.ts')],outfile:path.join(output,'entry.js'),bundle:true,platform:'node',format:'esm',target:'node22',external:['playwright-core','ws'],logLevel:'silent'});
fs.writeFileSync(path.join(output,'package.json'),JSON.stringify({type:'module',private:true}));
// Enrollment is source-agnostic. Recovery remains explicitly gated in entry.ts.
// `hotelIhgAccount` is the IHG account protocol this worker embeds; it must equal
// `ihgWorkerExtensionMarker` (checked by a test). Additive: the accessor never
// reads it, and `hotelIhgRecovery` is unchanged.
const ihgExtension='ihg-account-15';
fs.writeFileSync(path.join(output,'manifest.json'),JSON.stringify({sources:['alaska','delta','united','marriott','hilton','ihg'],recovery:['alaska','delta','united','hilton','ihg','marriott'],hotelProtocol,hotelHiltonRecovery:'ordinary-extension-v14',hotelIhgRecovery:'ordinary-extension-v2',hotelIhgAccount:ihgExtension,hotelMarriottRecovery:'ordinary-extension-v6',accessorProtocol:{minimum:3,maximum:3}}));
const dependency=path.join(root,'node_modules','playwright-core');
fs.cpSync(dependency,path.join(output,'node_modules','playwright-core'),{recursive:true});
fs.cpSync(path.join(root,'node_modules','ws'),path.join(output,'node_modules','ws'),{recursive:true});
console.log('Credential worker built: '+output);
