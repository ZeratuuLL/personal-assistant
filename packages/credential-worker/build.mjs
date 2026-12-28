import {build} from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const output=path.join(root,'dist','credential-worker');
// Rebuild this generated directory so removed dependencies cannot linger.
fs.rmSync(output,{recursive:true,force:true});
fs.mkdirSync(output,{recursive:true});
await build({entryPoints:[path.join(root,'packages/credential-worker/src/entry.ts')],outfile:path.join(output,'entry.js'),bundle:true,platform:'node',format:'esm',target:'node22',external:['playwright-core','ws'],logLevel:'silent'});
fs.writeFileSync(path.join(output,'package.json'),JSON.stringify({type:'module',private:true}));
// Enrollment is source-agnostic. Recovery remains explicitly gated in entry.ts.
// flightAlaskaRecovery tells the flight harness that this worker recovers Alaska
// in the everyday Chrome; the harness asks no worker without it.
// passwordRoute: this worker also delivers to the password extension and has its pairing mode.
fs.writeFileSync(path.join(output,'manifest.json'),JSON.stringify({sources:['alaska','delta','united','marriott','hilton','ihg'],flightAlaskaRecovery:'extension-v1',hotelCredentialChannel:1,jointRecovery:1,preparedRecovery:1,passwordRoute:1,accessorProtocol:{minimum:4,maximum:4}}));
const dependency=path.join(root,'node_modules','playwright-core');
fs.cpSync(dependency,path.join(output,'node_modules','playwright-core'),{recursive:true});
fs.cpSync(path.join(root,'node_modules','ws'),path.join(output,'node_modules','ws'),{recursive:true});
console.log('Credential worker built: '+output);
