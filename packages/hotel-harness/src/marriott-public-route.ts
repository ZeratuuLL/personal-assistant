import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {privateRead} from '../../browser-extension/src/install.js';
import {exactKeys} from '../../browser-extension/src/protocol.js';
import {readHotelDevelopmentConnection,hotelBrowserError} from './browser-connection.js';
import {Sessions,validate} from './session.js';
import {HotelError} from './errors.js';
export const marriottPublicRouteName='.marriott-public-route.json';
export interface MarriottPublicRoute {version:1;source:'marriott';profile:string;transport:{source:'hilton';profile:string}}
export function readMarriottPublicRoute(profile:string,sessions=new Sessions()):MarriottPublicRoute {
 validate('marriott',profile);const file=path.join(sessions.directory('marriott',profile),marriottPublicRouteName);
 try{
  if(!fs.lstatSync(file,{throwIfNoEntry:false}))throw new HotelError('MARRIOTT_PUBLIC_ROUTE_REQUIRED');
  const v:unknown=JSON.parse(privateRead(file,4096));
  if(!exactKeys(v,['version','source','profile','transport'])||v.version!==1||v.source!=='marriott'||v.profile!==profile||!exactKeys(v.transport,['source','profile'])||v.transport.source!=='hilton'||typeof v.transport.profile!=='string')throw new HotelError('HOTEL_BROWSER_STATE_INVALID');
  validate(v.transport.source,v.transport.profile);return v as unknown as MarriottPublicRoute;
 }catch(e){if(e instanceof HotelError)throw e;throw new HotelError('HOTEL_BROWSER_STATE_INVALID');}
}
export async function setupMarriottPublicRoute(profile:string,transportSource:string|undefined,transportProfile:string|undefined,sessions=new Sessions()):Promise<string>{
 validate('marriott',profile);validate(transportSource,transportProfile);
 if(transportSource!=='hilton')throw new HotelError('HOTEL_BROWSER_UNSUPPORTED');
 try{
  // Validate the already-installed transport directly, never its account binding.
  readHotelDevelopmentConnection(sessions.directory('hilton',transportProfile),'hilton',transportProfile);
  await sessions.locked('hilton',transportProfile,async directory=>{readHotelDevelopmentConnection(directory,'hilton',transportProfile);});
  await sessions.locked('marriott',profile,async directory=>{
   const file=path.join(directory,marriottPublicRouteName);if(fs.lstatSync(file,{throwIfNoEntry:false})?.isSymbolicLink())throw new HotelError('HOTEL_BROWSER_STATE_INVALID');
   const route:MarriottPublicRoute={version:1,source:'marriott',profile,transport:{source:'hilton',profile:transportProfile}},temp=file+'.'+randomBytes(12).toString('hex');
   try{fs.writeFileSync(temp,JSON.stringify(route)+'\n',{flag:'wx',mode:0o600});fs.renameSync(temp,file);}finally{fs.rmSync(temp,{force:true});}
  });
  return `Marriott ${profile} uses the existing ordinary Chrome installation ${transportSource}/${transportProfile}. Allow the Hotels extension access to www.marriott.com and keep that Chrome profile running. Public search is ready. To bind the intended signed-in account, run hotel auth attach --source marriott --profile ${profile}.`;
 }catch(e){throw hotelBrowserError(e);}
}
