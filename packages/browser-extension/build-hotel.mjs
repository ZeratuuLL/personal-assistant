import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ensureGenerated} from './generate-hotel-primitives.mjs';
import {bundleHotelScript} from './hotel-build.mjs';
import {artifactDigest} from './src/hotel/connector/release/artifact-digest.mjs';
const directory=path.dirname(fileURLToPath(import.meta.url));
ensureGenerated(); // injected connector primitives (primitives/generated/)
// `--out <absolute dir>` builds elsewhere (tests); the default is the repository's dist.
const outFlag=process.argv.indexOf('--out');
const output=outFlag>0?path.resolve(process.argv[outFlag+1]):path.resolve(directory,'../../dist/hotel-browser-extension');
const inventory=JSON.parse(fs.readFileSync(path.join(directory,'hotel-bundle.json'),'utf8'));
// Every script, the packaged injections script included, through the one shared build helper (hotel-build.mjs).
const files=new Map();
for(const [name,source] of Object.entries(inventory.scripts))files.set(name,Buffer.from(bundleHotelScript(path.join(directory,source)).text));
for(const [name,source] of Object.entries(inventory.assets))files.set(name,fs.readFileSync(path.join(directory,source)));
// Self-digest (artifact-digest S4): worker.js carries the quoted zero placeholder
// exactly once. D is the artifact digest of the placeholder form; D replaces it.
const zero='0'.repeat(64),placeholder=Buffer.from(JSON.stringify(zero)),worker=files.get('worker.js');
const at=worker.indexOf(placeholder);
if(at<0||worker.indexOf(placeholder,at+1)>=0)throw new Error('worker.js must embed the zero build placeholder exactly once');
const build=artifactDigest(files,zero);
files.set('worker.js',Buffer.concat([worker.subarray(0,at),Buffer.from(JSON.stringify(build)),worker.subarray(at+placeholder.length)]));
if(artifactDigest(files,build)!==build)throw new Error('embedded build digest is not self-consistent');
// A release is exactly these files: no stale entry from an earlier build survives.
fs.rmSync(output,{recursive:true,force:true});
fs.mkdirSync(output,{recursive:true});
for(const [name,bytes] of files)fs.writeFileSync(path.join(output,name),bytes);
console.log(`Hotel browser extension built (build ${build}).`);
