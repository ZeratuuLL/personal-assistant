import {searchHotels, renderHotels} from './search.js';
import {parseArgs} from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {connect, HotelError, Sessions, validate} from './session.js';
import {BackgroundBrowserError} from './background-browser.js';

async function main(): Promise<void> {
  const {values, positionals} = parseArgs({allowPositionals: true, options: {
    destination: {type:'string'}, 'check-in':{type:'string'}, 'check-out':{type:'string'}, adults:{type:'string'}, name:{type:'string'}, brand:{type:'string'}, limit:{type:'string'}, 'room-limit':{type:'string'}, refresh:{type:'boolean'}, json:{type:'boolean'},
    source: {type: 'string'}, profile: {type: 'string'}, help: {type: 'boolean'}, headed: {type: 'boolean'}, headless: {type:'boolean'}, background: {type:'boolean'}, 'clear-saved-tabs': {type:'boolean'},
  }});
  if (values.help || !positionals.length) {
    console.log('hotel sources | profiles --source ihg | profile add --source ihg --profile NAME | auth login|check --source ihg --profile NAME [--headed]\nSearch: hotel search --source ihg --profile NAME --destination DESTINATION --check-in YYYY-MM-DD --check-out YYYY-MM-DD [--adults 1] [--headed | --headless | --background] [--refresh] [--name TEXT] [--brand TEXT] [--limit 3] [--room-limit 3] [--json]\nSearches and auth checks default to headless. --background is an opt-in macOS launcher under validation; site popups can make it visible. Manual login is visible.');
    console.log('Visible setup: hotel auth login --source ihg --profile NAME [--clear-saved-tabs]. Clearing saved tabs is explicit and preserves browser login data.');
    return;
  }
  if ([values.headed,values.headless,values.background].filter(Boolean).length>1) throw new HotelError('INVALID_INPUT');
  const sessions = new Sessions();
  if (positionals.join(' ') === 'sources') {
    console.log('ihg — IHG Hotels & Resorts; saved sessions, hotel addresses, room-only refundable/non-refundable cash rates, points and fee details; one room and no children.'); return;
  }
  if (positionals.join(' ') === 'profiles') {
    console.log(JSON.stringify(sessions.list(values.source ?? ''))); return;
  }
  validate(values.source, values.profile);
  const command = positionals.join(' ');
  if(values['clear-saved-tabs'] && command!=='auth login')throw new HotelError('INVALID_INPUT');
  if (command === 'search') {
    const adults=Number(values.adults ?? '1'), limit=Number(values.limit ?? '3'), roomLimit=Number(values['room-limit'] ?? '3');
    if (!Number.isInteger(limit) || limit<1 || limit>10 || !Number.isInteger(roomLimit) || roomLimit<1 || roomLimit>10) throw new HotelError('INVALID_SEARCH');
    const result=await searchHotels({source:'ihg',profile:values.profile,destination:values.destination ?? '',checkIn:values['check-in'] ?? '',checkOut:values['check-out'] ?? '',adults}, {headed:values.headed,background:values.background,refresh:values.refresh,name:values.name,brand:values.brand,limit});
    console.log(values.json ? JSON.stringify(result) : renderHotels(result,{name:values.name,brand:values.brand,limit,roomLimit}));
    return;
  }
  if (command === 'profile add') {
    sessions.ensure(values.source!, values.profile);
    console.log(`IHG profile ${values.profile} is ready; login has not been verified.`); return;
  }
  if (command !== 'auth login' && command !== 'auth check') throw new HotelError('INVALID_INPUT');
  if(command==='auth login' && values.background)throw new HotelError('INVALID_INPUT');
  await connect(values.source!, values.profile, command === 'auth login', sessions, values.headed,values.background,values['clear-saved-tabs']);
  console.log(`IHG profile ${values.profile}: signed-in browser session verified for this invocation.`);
}
main().catch(error => {
  const safe = error instanceof HotelError ? error : error instanceof BackgroundBrowserError ?
    new HotelError(error.step==='profile-in-use'?'PROFILE_BUSY':'BACKGROUND_BROWSER_ERROR',error.step) : new HotelError('BROWSER_ERROR');
  let log = '';
  try {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-harness-'));
    fs.chmodSync(directory, 0o700);
    log = path.join(directory, 'diagnostic.json');
    fs.writeFileSync(log, JSON.stringify({source: 'ihg', code: safe.code, step:safe.step, explanation: safe.message, capturedAt: new Date().toISOString()}), {mode: 0o600});
  } catch { /* Preserve the original error even when diagnostics cannot be written. */ }
  console.error(`IHG ${safe.code}: ${safe.message}\n${log ? `Diagnostic: ${log}` : 'Diagnostic log could not be written.'}`);
  process.exitCode = 1;
});
