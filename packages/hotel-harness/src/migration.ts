import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {Sessions,validate} from './session.js';
import {legacyProfilesRoot} from './legacy-profiles.js';
import {HotelError} from './errors.js';
import {profileProcesses} from './background-browser.js';
import {withProfileLock} from '../../flight-harness/src/profile-lock.js';
const run=promisify(execFile);

// Preserve the explicitly selected legacy browser. Never merge or replace a
// populated destination; source guards also exclude the old mkdir-lock harness.
export async function migrateHotelProfile(source:string,profile:string,from=legacyProfilesRoot,store=new Sessions(),
  processes=async()=>(await run('/bin/ps',['-axo','pid=,command='],{maxBuffer:4*1024*1024})).stdout):Promise<void>{
  validate(source,profile);
  if(!path.isAbsolute(from))throw new HotelError('INVALID_INPUT');
  const original=path.join(from,source,profile), browser=path.join(original,'browser');
  const destination=store.directory(source,profile),target=path.join(destination,'browser');
  if(destination===original||destination.startsWith(original+path.sep))throw new HotelError('INVALID_INPUT');
  for(const file of [from,path.join(from,source),original,browser]){
    const stat=fs.lstatSync(file,{throwIfNoEntry:false});
    if(!stat?.isDirectory()||stat.isSymbolicLink()||stat.uid!==process.getuid?.())throw new HotelError('PROFILE_MISMATCH');
  }
  const binding=path.join(original,'profile.json');
  try{
    if(!fs.lstatSync(binding).isFile()||fs.lstatSync(binding).isSymbolicLink())throw Error();
    const value=JSON.parse(fs.readFileSync(binding,'utf8'));
    if(value.version!==1||value.source!==source||value.profile!==profile)throw Error();
  }catch{throw new HotelError('PROFILE_MISMATCH');}
  const guard=path.join(original,'.lock');
  try{fs.mkdirSync(guard,{mode:0o700});}catch{throw new HotelError('PROFILE_BUSY');}
  try{await withProfileLock(store.root,source,profile,async()=>{
    const list=await processes();
    if(profileProcesses(list,fs.realpathSync(browser)).length||profileProcesses(list,target).length)throw new HotelError('PROFILE_BUSY');
    if(fs.lstatSync(target,{throwIfNoEntry:false}))throw new HotelError('PROFILE_ALREADY_EXISTS');
    store.ensure(source,profile,true);
    const staging=fs.mkdtempSync(path.join(destination,'.migration-'));
    try{
      fs.cpSync(browser,path.join(staging,'browser'),{recursive:true,preserveTimestamps:true,errorOnExist:true,force:false,
        filter:file=>{const stat=fs.lstatSync(file);if(stat.isSymbolicLink()||(!stat.isDirectory()&&!stat.isFile()))throw new HotelError('PROFILE_MISMATCH');return true;}});
      fs.chmodSync(path.join(staging,'browser'),0o700);
      fs.renameSync(path.join(staging,'browser'),target);
    }finally{fs.rmSync(staging,{recursive:true,force:true});}
  });}finally{fs.rmdirSync(guard);}
}
