import {validMarriottPublicPriceDiagnostic} from '../../browser-extension/src/hotel/marriott-public-price-protocol.js';
import {setupMarriottPublicRoute} from './marriott-public-route.js';
import {parseOccupancy,parsePayments,boundedInteger,expandStays,comparisonTargets,validateCriteria} from './request.js';
import {compareHotels,comparisonJSON,renderComparison} from './comparison.js';
import type {SearchCriteria} from './types.js';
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
  const {values:parsed, positionals} = parseArgs({allowPositionals: true, options: {
    rooms:{type:'string'},'room-adults':{type:'string'},'child-ages':{type:'string'},currency:{type:'string'},payments:{type:'string'},'scan-limit':{type:'string'},'cash-min':{type:'string'},'cash-max':{type:'string'},'points-min':{type:'string'},'points-max':{type:'string'},'points-program':{type:'string'},'arrival-from':{type:'string'},'arrival-through':{type:'string'},nights:{type:'string'},'weekdays-only':{type:'boolean'},
    destination: {type:'string'}, 'check-in':{type:'string'}, 'check-out':{type:'string'}, adults:{type:'string'}, name:{type:'string'}, brand:{type:'string'}, limit:{type:'string'}, 'room-limit':{type:'string'}, refresh:{type:'boolean'}, json:{type:'boolean'},
    'transport-source':{type:'string'},'transport-profile':{type:'string'},'browser-directory':{type:'string'}, from:{type:'string'}, source: {type: 'string',multiple:true}, profile: {type: 'string',multiple:true}, help: {type: 'boolean'}, headed: {type: 'boolean'}, headless: {type:'boolean'}, background: {type:'boolean'}, 'clear-saved-tabs': {type:'boolean'},
  }});
  const values={...parsed,source:parsed.source?.[0],profile:parsed.profile?.[0]};
  if(isHotelSource(values.source))selectedSource=values.source;
  if (values.help || !positionals.length) {
    console.log('hotel sources | profiles --source SOURCE | profile add --source SOURCE --profile NAME | auth setup|login|check|status|enroll|authorize --source SOURCE --profile NAME [--headed]\nSearch: hotel search --source SOURCE --profile NAME --destination DESTINATION --check-in YYYY-MM-DD --check-out YYYY-MM-DD [--adults 1] [--headed | --headless | --background] [--refresh] [--name TEXT] [--brand TEXT] [--limit 3] [--room-limit 3] [--json]\nSearches and auth checks run in the background on macOS. --headed or --headless explicitly selects another mode. Manual login is visible.');
    console.log('SOURCE is ihg, hilton or marriott.');
    console.log('Compare: hotel compare --source ihg --source hilton --source marriott --profile NAME --destination Miami --check-in YYYY-MM-DD --check-out YYYY-MM-DD. Repeat --profile in source order for different aliases. An explicit profile is required.');
    console.log("Guests: --rooms 2 --adults 2 means two adults per room. --room-adults 2,1 instead allows unequal adults; --child-ages '[[7],[]]' supplies ages per room. Current IHG native support is one room, 1–4 adults, no children, USD.");
    console.log('Dates: exact check-in/out OR --arrival-from YYYY-MM-DD --arrival-through YYYY-MM-DD --nights 2 (inclusive, at most 31 stays). --weekdays-only excludes Friday/Saturday nights.');
    console.log('JSON: exact-date search returns one hotel result; flexible-date search and compare return per-provider/per-stay outcomes.');
    console.log('Prices: --currency USD --payments cash,points,cash_points --cash-min AMOUNT --cash-max AMOUNT --points-program "IHG One Rewards" --points-max POINTS. Cash budgets cover all rooms and nights; unknown mandatory fees cannot pass a hard budget. IHG supports native Points & Cash with separate refund rules; additional reward-stay fees remain unverified. Certificates are deferred.');
    console.log('Coverage: --scan-limit defaults to IHG10/max30, Hilton3/max10 (further bounded by request budget) prices candidates before --limit 3 (max 10) displays eligible hotels; --room-limit 3 bounds displayed room types. Cheapest ranking covers only the priced set. Hilton has live one-room cash/points/Points & Money and one two-room cash example; multiroom rewards and complete fees remain unverified. Marriott supports requested one-room USD public nightly-from cash; stay totals, identity, audience, points, fees and cancellation remain unverified.');
    console.log('Ordinary Chrome (Hilton): hotel browser setup --source hilton --profile NAME [--browser-directory ABSOLUTE_SAVED_DIRECTORY], then browser open and auth attach. Subsequent auth check/login reuse this configured connection and detect completion automatically.');
    console.log('Marriott public route: hotel browser setup --source marriott --profile NAME --transport-source hilton --transport-profile INSTALLED_PROFILE. Reuses an existing installation; no Marriott account attachment or Keychain access.');
    console.log('Migration: hotel profile migrate --source SOURCE --profile NAME [--from ABSOLUTE_LEGACY_ROOT]. Offline saved-tab cleanup: hotel auth prepare --source SOURCE --profile NAME --clear-saved-tabs.');
    console.log('Visible setup: hotel auth login --source SOURCE --profile NAME [--clear-saved-tabs]. Use a retained interactive terminal (TTY); after completing website sign-in, send Enter to that same process for one verification. No authentication polling runs while you type. Clearing saved tabs is explicit and preserves browser login data.');
    return;
  }
  if((values['transport-source']!==undefined||values['transport-profile']!==undefined)&&positionals.join(' ')!=='browser setup')throw new HotelError('INVALID_INPUT');
  if ([values.headed,values.headless,values.background].filter(Boolean).length>1) throw new HotelError('INVALID_INPUT');
  const sessions = new Sessions();
  if (positionals.join(' ') === 'sources') {
    for(const [id,source] of Object.entries(hotelSourceCatalog))console.log(`${id} — ${source.name}; ${hotelProviderAvailable(id as HotelSource)?(id==='ihg'?'saved sessions, room-only cash rates, points, native Points & Cash and fee details':id==='hilton'?'ordinary-Chrome one-room cash/points/Points & Money and one two-room cash example verified live; complete fees and multiroom rewards unverified; children unsupported':'ordinary-Chrome one-room USD public nightly-from cash; identity, fees, cancellation and points unverified'):'adapter unavailable; credential enrollment supported'}.`); return;
  }
  if (positionals.join(' ') === 'profiles') {
    console.log(JSON.stringify(sessions.list(values.source ?? ''))); return;
  }
  const searchCommand=positionals.join(' ');
  if(searchCommand==='search'||searchCommand==='compare'){
    if(values['browser-directory']||values['clear-saved-tabs'])throw new HotelError('INVALID_INPUT');
    if(searchCommand==='search'&&((parsed.source?.length??0)!==1||(parsed.profile?.length??0)!==1))throw new HotelError('INVALID_COMPARISON');
    const targets=comparisonTargets(parsed.source??[],parsed.profile??[]);
    const occupancy=parseOccupancy({rooms:values.rooms,adults:values.adults,roomAdults:values['room-adults'],childAges:values['child-ages']});
    const payments=parsePayments(values.payments),currency=values.currency??'USD';
    const amount=(value:string|undefined):number|undefined=>{if(value===undefined)return;if(!/^\d+(?:\.\d+)?$/.test(value))throw new HotelError('INVALID_BUDGET');return Number(value);};
    const cashMin=amount(values['cash-min']),cashMax=amount(values['cash-max']),pointsMin=amount(values['points-min']),pointsMax=amount(values['points-max']);
    const criteria:SearchCriteria={name:values.name,brand:values.brand,scanLimit:values['scan-limit']===undefined?undefined:boundedInteger(values['scan-limit'],1,30),limit:boundedInteger(values.limit??'3',1,10),roomLimit:boundedInteger(values['room-limit']??'3',1,10),budgets:{
      cash:cashMin!==undefined||cashMax!==undefined?{min:cashMin,max:cashMax}:undefined,
      points:pointsMin!==undefined||pointsMax!==undefined?{program:values['points-program']??'',min:pointsMin,max:pointsMax}:undefined,
    }};
    if(values['points-program']!==undefined&&!criteria.budgets?.points)throw new HotelError('INVALID_BUDGET');
    validateCriteria(criteria);
    const stays={checkIn:values['check-in'],checkOut:values['check-out'],arrivalFrom:values['arrival-from'],arrivalThrough:values['arrival-through'],nights:values.nights===undefined?undefined:boundedInteger(values.nights,1,365),weekdaysOnly:values['weekdays-only']};
    const options={headed:values.headed,background:values.headless?false:values.background,refresh:values.refresh};
    if(searchCommand==='search'&&stays.checkIn!==undefined){
      const stay=expandStays(stays)[0]!;
      const result=await searchHotels({...targets[0]!,...stay,destination:values.destination??'',occupancy,currency,payments},{...criteria,...options});
      console.log(values.json?JSON.stringify(hotelJSON(result,criteria),null,2):renderHotels(result,criteria));
    }else {
      const result=await compareHotels({targets,destination:values.destination??'',occupancy,currency,payments,stays,criteria},options);
      console.log(values.json?JSON.stringify(comparisonJSON(result),null,2):renderComparison(result));
      if(result.outcomes.every(outcome=>outcome.status!=='success'))process.exitCode=1;
    }
    return;
  }
  if((parsed.source?.length??0)>1||(parsed.profile?.length??0)>1)throw new HotelError('INVALID_INPUT');
  validate(values.source, values.profile);
  const source=values.source as HotelSource,label=hotelSourceCatalog[source].label;
  const command = positionals.join(' ');
  if(values['browser-directory'] && command!=='browser setup')throw new HotelError('INVALID_INPUT');
  if(command==='browser setup'){
    if(source==='marriott'){if(values['browser-directory'])throw new HotelError('INVALID_INPUT');console.log(await setupMarriottPublicRoute(values.profile,values['transport-source'],values['transport-profile'],sessions));return;}
    if(values['transport-source']!==undefined||values['transport-profile']!==undefined)throw new HotelError('INVALID_INPUT');
    const result=await setupHotelBrowser(source,values.profile,{browserDirectory:values['browser-directory'],sessions});
    console.log(result.instructionsText+(result.changed?'Extension files are ready; load them or Reload an existing installation.':'Extension files are unchanged.'));return;
  }
  if(command==='browser open'){await openHotelBrowser(source,values.profile,sessions);console.log('Requested the selected ordinary Chrome profile. Install or enable its hotel extension in Chrome Extensions.');return;}
  const extensionRoute=source==='hilton'||hasHotelConnection(source,values.profile,sessions);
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
  let publicSuffix='';
  if(selectedSource==='marriott'&&safe.step){
    const tokens=safe.step.match(/(?:^| \| )marriott-public-[a-z-]+:stage=([a-z-]+):elapsedMs=(\d{1,6}):stageElapsedMs=(\d{1,6})$/);
    if(tokens){const d={stage:tokens[1],elapsedMs:Number(tokens[2]),stageElapsedMs:Number(tokens[3])};if(validMarriottPublicPriceDiagnostic(d))publicSuffix=` Stage: ${d.stage}; elapsed ${(d.elapsedMs/1000).toFixed(1)}s (stage ${(d.stageElapsedMs/1000).toFixed(1)}s).`;}
  }
  console.error(`${selectedSource?hotelSourceCatalog[selectedSource].label:'Hotel'} ${safe.code}: ${safe.message}${publicSuffix}${safe.code==='DESTINATION_AMBIGUOUS'&&safe.step?' '+safe.step:''}\n${log ? `Diagnostic: ${log}` : 'Diagnostic log could not be written.'}`);
  process.exitCode = 1;
});
