import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {bundleHotelScript} from './hotel-build.mjs';
import {artifactDigest} from './src/hotel/connector/release/artifact-digest.mjs';
import {jointExtensionRelease} from './src/installation-name.mjs';
import {installationInstances} from './src/installation-instance.mjs';
const directory=path.dirname(fileURLToPath(import.meta.url));
// `--installation test` builds the same release under the test installation's name.
const installationFlags=process.argv.filter(value=>value==='--installation').length;
const installationAt=process.argv.indexOf('--installation');
const installation=installationFlags?process.argv[installationAt+1]:'joint';
if(installationFlags>1||!['joint','test'].includes(installation))throw new Error('Invalid installation selection');
const instance=installation==='test'?installationInstances.test:installationInstances.installed;
// `--out <absolute dir>` builds elsewhere (tests); the default is the repository's dist.
const outFlag=process.argv.indexOf('--out');
const output=outFlag>0?path.resolve(process.argv[outFlag+1]):path.resolve(directory,`../../dist/${installation}-browser-extension`);
// A release is exactly these files: no stale entry from an earlier build survives.
fs.rmSync(output,{recursive:true,force:true});
fs.mkdirSync(output,{recursive:true});
const inventory=JSON.parse(fs.readFileSync(path.join(directory,'hotel-bundle.json'),'utf8'));
// Every script through the one shared build helper (hotel-build.mjs).
for(const [name,source] of Object.entries(inventory.scripts))fs.writeFileSync(path.join(output,name),bundleHotelScript(path.join(directory,source),{installation:'joint'}).text);
for(const [name,source] of Object.entries(inventory.assets))fs.copyFileSync(path.join(directory,source),path.join(output,name));
const manifestFile=path.join(output,'manifest.json'),manifest=JSON.parse(fs.readFileSync(manifestFile,'utf8'));
manifest.name=instance.extensionName;
manifest.version=jointExtensionRelease;
fs.writeFileSync(manifestFile,JSON.stringify(manifest,null,2)+'\n');
// Self-digest (artifact-digest S4): worker.js carries the quoted zero placeholder
// exactly once. D is the artifact digest of the placeholder form; D replaces it.
const files=new Map(fs.readdirSync(output).map(name=>[name,fs.readFileSync(path.join(output,name))]));
const zero='0'.repeat(64),placeholder=Buffer.from(JSON.stringify(zero)),worker=files.get('worker.js');
const at=worker.indexOf(placeholder);
if(at<0||worker.indexOf(placeholder,at+1)>=0)throw new Error('worker.js must embed the zero build placeholder exactly once');
const build=artifactDigest(files,zero);
files.set('worker.js',Buffer.concat([worker.subarray(0,at),Buffer.from(JSON.stringify(build)),worker.subarray(at+placeholder.length)]));
if(artifactDigest(files,build)!==build)throw new Error('embedded build digest is not self-consistent');
fs.writeFileSync(path.join(output,'worker.js'),files.get('worker.js'));
console.log(`${installation==='test'?instance.extensionName:'Personal Assistant'} extension built (build ${build}).`);
