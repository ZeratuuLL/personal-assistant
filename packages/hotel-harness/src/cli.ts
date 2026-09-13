import {hasHotelConnection,setupHotelBrowser,openHotelBrowser,connectHotelBrowser} from './browser-connection.js';
import {terminalLoginConfirmation} from './manual-login.js';
import {hotelSourceCatalog,isHotelSource,type HotelSource} from './sources.js';
import {hotelProviderAvailable} from './providers/registry.js';
import {hotelPreparationBrowser} from './account.js';
import {setupHotel,withHotelRecovery} from './recovery.js';
import {prepareQuietBrowser} from './browser.js';
import {migrateHotelProfile} from './migration.js';
import {hotelCredentials} from './credentials.js';
import {searchHotels, renderHotels, hotelJSON} from './search.js';
import {parseArgs} from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {connect, HotelError, Sessions, validate} from './session.js';
import {BackgroundBrowserError} from './background-browser.js';

let selectedSource:HotelSource|undefined;
async function main(): Promise<void> {
  const {values, positionals} = parseArgs({allowPositionals: true, options: {
    destination: {type:'string'}, 'check-in':{type:'string'}, 'check-out':{type:'string'}, adults:{type:'string'}, name:{type:'string'}, brand:{type:'string'}, limit:{type:'string'}, 'room-limit':{type:'string'}, refresh:{type:'boolean'}, json:{type:'boolean'},
    'browser-directory':{type:'string'}, from:{type:'string'}, source: {type: 'string'}, profile: {type: 'string'}, help: {type: 'boolean'}, headed: {type: 'boolean'}, headless: {type:'boolean'}, background: {type:'boolean'}, 'clear-saved-tabs': {type:'boolean'},
  }});
  if(isHotelSource(values.source))selectedSource=values.source;
  if (values.help || !positionals.length) {
    console.log('hotel sources | profiles --source SOURCE | profile add --source SOURCE --profile NAME | auth setup|login|check|status|enroll|authorize --source SOURCE --profile NAME [--headed]\nSearch: hotel search --source SOURCE --profile NAME --destination DESTINATION --check-in YYYY-MM-DD --check-out YYYY-MM-DD [--adults 1] [--headed | --headless | --background] [--refresh] [--name TEXT] [--brand TEXT] [--limit 3] [--room-limit 3] [--json]\nSearches and auth checks run in the background on macOS. --headed or --headless explicitly selects another mode. Manual login is visible.');
    console.log('SOURCE is ihg, hilton or marriott.');
    console.log('Ordinary Chrome (Hilton): hotel browser setup --source hilton --profile NAME [--browser-directory ABSOLUTE_SAVED_DIRECTORY], then browser open and auth attach. Subsequent auth check/login reuse this configured connection and detect completion automatically.');
    console.log('Migration: hotel profile migrate --source SOURCE --profile NAME [--from ABSOLUTE_LEGACY_ROOT]. Offline saved-tab cleanup: hotel auth prepare --source SOURCE --profile NAME --clear-saved-tabs.');
    console.log('Visible setup: hotel auth login --source SOURCE --profile NAME [--clear-saved-tabs]. Use a retained interactive terminal (TTY); after completing website sign-in, send Enter to that same process for one verification. No authentication polling runs while you type. Clearing saved tabs is explicit and preserves browser login data.');
    return;
  }
  if ([values.headed,values.headless,values.background].filter(Boolean).length>1) throw new HotelError('INVALID_INPUT');
  const sessions = new Sessions();
  if (positionals.join(' ') === 'sources') {
    for(const [id,source] of Object.entries(hotelSourceCatalog))console.log(`${id} — ${source.name}; ${hotelProviderAvailable(id as HotelSource)?(id==='ihg'?'saved sessions, room-only cash rates, points and fee details':'authentication adapter installed; rate retrieval unfinished'):'adapter unavailable; credential enrollment supported'}.`); return;
  }
  if (positionals.join(' ') === 'profiles') {
    console.log(JSON.stringify(sessions.list(values.source ?? ''))); return;
  }
  validate(values.source, values.profile);
  const source=values.source as HotelSource,label=hotelSourceCatalog[source].label;
  const command = positionals.join(' ');
  if(values['browser-directory'] && command!=='browser setup')throw new HotelError('INVALID_INPUT');
  if(command==='browser setup'){
    const result=await setupHotelBrowser(source,values.profile,{browserDirectory:values['browser-directory'],sessions});
    console.log(result.instructionsText+(result.changed?'Extension files are ready; load them or Reload an existing installation.':'Extension files are unchanged.'));return;
  }
  if(command==='browser open'){await openHotelBrowser(source,values.profile,sessions);console.log('Requested the selected ordinary Chrome profile. Install or enable its hotel extension in Chrome Extensions.');return;}
  const extensionRoute=hasHotelConnection(source,values.profile,sessions);
  if(command==='auth attach'||(extensionRoute&&['auth setup','auth login','auth check'].includes(command))){
    if(values.headed||values.headless||values.background||values['clear-saved-tabs'])throw new HotelError('INVALID_INPUT');
    const action=command==='auth login'?'manual':command==='auth setup'?'setup':command==='auth attach'?'attach':'check';
    await connectHotelBrowser(source,values.profile,action,{sessions,onProgress:event=>console.error(event==='account-confirmation'?`Confirm the masked ${label} account for ${values.profile} in the connection page.`:`Complete ${label} sign-in in the owned browser tab. Completion is detected automatically.`)});
    console.log(`${label} profile ${values.profile}: account verified; owned tabs closed.`);return;
  }
  if(values['clear-saved-tabs'] && !['auth login','auth prepare'].includes(command))throw new HotelError('INVALID_INPUT');
  if(command==='auth prepare'){
    if(!values['clear-saved-tabs'])throw new HotelError('INVALID_INPUT');
    await sessions.locked(values.source!,values.profile,directory=>prepareQuietBrowser(hotelPreparationBrowser(directory,values.profile!,source)));
    console.log(`${label} saved-window state is ready for background use; login data was preserved.`);return;
  }
  if (command === 'search') {
    const adults=Number(values.adults ?? '1'), limit=Number(values.limit ?? '3'), roomLimit=Number(values['room-limit'] ?? '3');
    if (!Number.isInteger(limit) || limit<1 || limit>10 || !Number.isInteger(roomLimit) || roomLimit<1 || roomLimit>10) throw new HotelError('INVALID_SEARCH');
    const result=await searchHotels({source,profile:values.profile,destination:values.destination ?? '',checkIn:values['check-in'] ?? '',checkOut:values['check-out'] ?? '',adults}, {headed:values.headed,background:values.headless?false:values.background,refresh:values.refresh,name:values.name,brand:values.brand,limit});
    const filters={name:values.name,brand:values.brand,limit,roomLimit};
    console.log(values.json ? JSON.stringify(hotelJSON(result,filters)) : renderHotels(result,filters));
    return;
  }
  if(command==='auth setup'){await setupHotel(source,values.profile);console.log(`${label} account and session verified.`);return;}
  if(command==='profile migrate'){
    await migrateHotelProfile(values.source!,values.profile,values.from);
    console.log(`${label} browser state imported; the original was preserved. Account verification is still required.`);return;
  }
  if(['auth status','auth enroll','auth authorize'].includes(command)){
    console.log(await hotelCredentials(command.split(' ')[1] as 'status'|'enroll'|'authorize',source,values.profile));return;
  }
  if (command === 'profile add') {
    sessions.ensure(values.source!, values.profile);
    console.log(`${label} profile ${values.profile} is ready; login has not been verified.`); return;
  }
  if (command !== 'auth login' && command !== 'auth check') throw new HotelError('INVALID_INPUT');
  if(command==='auth login' && (values.background || values.headless))throw new HotelError('INVALID_INPUT');
  const confirmation=command==='auth login'?terminalLoginConfirmation(process.stdin):undefined;
  const run=()=>connect(values.source!, values.profile!, command === 'auth login', sessions, values.headed,values.headless?false:values.background,values['clear-saved-tabs'],confirmation);
  try{if(command==='auth check')await withHotelRecovery(source,values.profile,run);else await run();}
  finally{confirmation?.close();}
  console.log(`${label} profile ${values.profile}: signed-in browser session verified for this invocation.`);
}
main().catch(error => {
  const safe = error instanceof HotelError ? error : error instanceof BackgroundBrowserError ?
    new HotelError(error.step==='profile-in-use'?'PROFILE_BUSY':'BACKGROUND_BROWSER_ERROR',error.step) : new HotelError('BROWSER_ERROR');
  let log = '';
  try {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-harness-'));
    fs.chmodSync(directory, 0o700);
    log = path.join(directory, 'diagnostic.json');
    fs.writeFileSync(log, JSON.stringify({source:selectedSource, code: safe.code, step:safe.step, explanation: safe.message, capturedAt: new Date().toISOString()}), {mode: 0o600});
  } catch { /* Preserve the original error even when diagnostics cannot be written. */ }
  console.error(`${selectedSource?hotelSourceCatalog[selectedSource].label:'Hotel'} ${safe.code}: ${safe.message}\n${log ? `Diagnostic: ${log}` : 'Diagnostic log could not be written.'}`);
  process.exitCode = 1;
});
