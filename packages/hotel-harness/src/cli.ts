import {searchHotels, renderHotels} from './search.js';
import {parseArgs} from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {connect, HotelError, Sessions, validate} from './session.js';

async function main(): Promise<void> {
  const {values, positionals} = parseArgs({allowPositionals: true, options: {
    destination: {type:'string'}, 'check-in':{type:'string'}, 'check-out':{type:'string'}, adults:{type:'string'}, name:{type:'string'}, brand:{type:'string'}, limit:{type:'string'}, refresh:{type:'boolean'}, json:{type:'boolean'},
    source: {type: 'string'}, profile: {type: 'string'}, help: {type: 'boolean'}, headed: {type: 'boolean'},
  }});
  if (values.help || !positionals.length) {
    console.log('hotel sources | profiles --source ihg | profile add --source ihg --profile NAME | auth login|check --source ihg --profile NAME [--headed]\nSearch: hotel search --source ihg --profile NAME --destination EXACT_SUGGESTION --check-in YYYY-MM-DD --check-out YYYY-MM-DD [--adults 1] [--headed] [--refresh] [--name TEXT] [--brand TEXT] [--limit 10] [--json]');
    return;
  }
  const sessions = new Sessions();
  if (positionals.join(' ') === 'sources') {
    console.log('ihg — IHG Hotels & Resorts; saved sessions and initial cash hotel availability, one room and no children. Price period unverified.'); return;
  }
  if (positionals.join(' ') === 'profiles') {
    console.log(JSON.stringify(sessions.list(values.source ?? ''))); return;
  }
  validate(values.source, values.profile);
  const command = positionals.join(' ');
  if (command === 'search') {
    const adults=Number(values.adults ?? '1'), limit=Number(values.limit ?? '10');
    if (!Number.isInteger(limit) || limit<1 || limit>100) throw new HotelError('INVALID_SEARCH');
    const result=await searchHotels({source:'ihg',profile:values.profile,destination:values.destination ?? '',checkIn:values['check-in'] ?? '',checkOut:values['check-out'] ?? '',adults}, {headed:values.headed,refresh:values.refresh});
    console.log(values.json ? JSON.stringify(result) : renderHotels(result,{name:values.name,brand:values.brand,limit}));
    return;
  }
  if (command === 'profile add') {
    sessions.ensure(values.source!, values.profile);
    console.log(`IHG profile ${values.profile} is ready; login has not been verified.`); return;
  }
  if (command !== 'auth login' && command !== 'auth check') throw new HotelError('INVALID_INPUT');
  await connect(values.source!, values.profile, command === 'auth login', sessions, values.headed ?? false);
  console.log(`IHG profile ${values.profile}: signed-in browser session verified for this invocation.`);
}
main().catch(error => {
  const safe = error instanceof HotelError ? error : new HotelError('BROWSER_ERROR');
  let log = '';
  try {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-harness-'));
    fs.chmodSync(directory, 0o700);
    log = path.join(directory, 'diagnostic.json');
    fs.writeFileSync(log, JSON.stringify({source: 'ihg', code: safe.code, explanation: safe.message, capturedAt: new Date().toISOString()}), {mode: 0o600});
  } catch { /* Preserve the original error even when diagnostics cannot be written. */ }
  console.error(`IHG ${safe.code}: ${safe.message}\n${log ? `Diagnostic: ${log}` : 'Diagnostic log could not be written.'}`);
  process.exitCode = 1;
});
