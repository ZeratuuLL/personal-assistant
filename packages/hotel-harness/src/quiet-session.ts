import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

const proofFile=(directory:string)=>path.join(directory,'.hotel-clean-session.json');

// Only file names and metadata; never parse Chrome's session contents or cookies.
// External use of this profile changes the snapshot and requires visible setup.
function snapshot(directory:string):string {
  const sessions=path.join(directory,'Default','Sessions');
  if(!fs.existsSync(sessions))return '[]';
  if(fs.lstatSync(sessions).isSymbolicLink())throw Error('Invalid session directory');
  return JSON.stringify(fs.readdirSync(sessions).filter(name=>/^(Session|Tabs)_\d+$/.test(name)).sort().map(name=>{
    const stat=fs.lstatSync(path.join(sessions,name));
    if(!stat.isFile() || stat.isSymbolicLink())throw Error('Invalid session file');
    return {name,size:stat.size,mtimeMs:stat.mtimeMs};
  }));
}

export function hasCleanSession(directory:string):boolean {
  try {
    const file=proofFile(directory),stat=fs.lstatSync(file);
    if(!stat.isFile() || stat.isSymbolicLink())return false;
    const saved=JSON.parse(fs.readFileSync(file,'utf8'));
    return saved.version===1 && saved.snapshot===snapshot(directory);
  } catch {return false;}
}

export function forgetCleanSession(directory:string):void {
  fs.rmSync(proofFile(directory),{force:true});
}

// Call only after a connected browser had zero pages and exited cleanly.
export function recordCleanSession(directory:string):void {
  const file=proofFile(directory),temporary=file+'.'+randomUUID();
  try {
    fs.writeFileSync(temporary,JSON.stringify({version:1,snapshot:snapshot(directory)}),{flag:'wx',mode:0o600});
    fs.renameSync(temporary,file);
  } finally {fs.rmSync(temporary,{force:true});}
}
