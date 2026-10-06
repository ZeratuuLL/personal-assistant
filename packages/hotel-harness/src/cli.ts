import {setupIhgOrdinaryRoute,connectIhgOrdinaryBrowser,reauthorizeIhgRecovery} from './ihg-browser-account.js';
import {refuseManagedHotelBrowser} from './ordinary-only.js';
import {marriottPublicPriceStages} from '../../browser-extension/src/hotel/marriott-public-price-protocol.js';
import {setupMarriottPublicRoute} from './marriott-public-route.js';
import {setupHyattPublicRoute} from './hyatt-public-route.js';
import {connectHyattAccount,reauthorizeHyattRecovery} from './hyatt-account-connect.js';
import {probeHyattLoginForm} from './hyatt-form-probe.js';
import {probeMarriottLoginForm} from './marriott-form-probe.js';
import {probeIhgOwnership} from './ihg-ownership-probe.js';
import {prepareIhgRecovery} from './ihg-prepare.js';
import {prepareHiltonRecovery} from './hilton-prepare.js';
import {activateIhgSignIn} from './ihg-activation.js';
import {connectMarriottAccount,reauthorizeMarriottRecovery} from './marriott-account-connect.js';
import {validateHyattPublicCriteria} from './hyatt-public-search.js';
import {parseOccupancy,parsePayments,boundedInteger,expandStays,comparisonTargets,validateCriteria} from './request.js';
import {compareHotels,comparisonJSON,renderComparison} from './comparison.js';
import type {SearchCriteria} from './types.js';
import {hasHotelConnection,setupHotelBrowser,openHotelBrowser,connectHotelBrowser,reauthorizeHotelRecovery} from './browser-connection.js';
import {terminalLoginConfirmation} from './manual-login.js';
import {hotelSourceCatalog,hyattPublicCapabilities,isHotelSource,type HotelSource} from './sources.js';
import {hotelProviderAvailable} from './providers/registry.js';
import {hotelPreparationBrowser} from './account.js';
import {recoverHotel,setupHotel,withHotelRecovery,withIhgRecovery} from './recovery.js';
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
    'transport-source':{type:'string'},'transport-profile':{type:'string'},'browser-directory':{type:'string'}, from:{type:'string'}, source: {type: 'string',multiple:true}, profile: {type: 'string',multiple:true}, help: {type: 'boolean'}, headed: {type: 'boolean'}, headless: {type:'boolean'}, background: {type:'boolean'}, 'clear-saved-tabs': {type:'boolean'}, 'verify-access':{type:'boolean'}, target:{type:'string'}, inspect:{type:'boolean'}, 'sign-out':{type:'boolean'}, structure:{type:'boolean'}, 'sign-in':{type:'boolean'},
  }});
  // The prepare-recovery mode flags belong to that developer command only;
  // `--structure` (v4) only with `--inspect`; `--sign-in` (activation) alone.
  if((parsed.inspect||parsed['sign-out']||parsed.structure||parsed['sign-in'])&&positionals.join(' ')!=='dev prepare-recovery'||parsed.structure&&!parsed.inspect||
   parsed['sign-in']&&(parsed.inspect||parsed['sign-out']||parsed.structure))throw new HotelError('INVALID_INPUT');
  const values={...parsed,source:parsed.source?.[0],profile:parsed.profile?.[0]};
  if(isHotelSource(values.source))selectedSource=values.source;
  if (values.help || !positionals.length) {
    console.log('hotel sources | profiles --source SOURCE | profile add --source SOURCE --profile NAME | browser open --source SOURCE --profile NAME | auth setup|login|check|reauthorize|status|enroll|migrate --source SOURCE --profile NAME [--headed]\nCredential access: auth status --source SOURCE --profile NAME [--verify-access]\nSearch: hotel search --source SOURCE --profile NAME --destination DESTINATION --check-in YYYY-MM-DD --check-out YYYY-MM-DD [--adults 1] [--headed | --headless | --background] [--refresh] [--name TEXT] [--brand TEXT] [--limit 3] [--room-limit 3] [--json]\nHotel requests use the connected everyday Chrome profile. Dedicated browser modes are disabled. Manual login is visible when supported.');
    console.log('SOURCE is ihg, hilton, marriott or hyatt. Account checks reuse the installed everyday-Chrome session. Every supported hotel source can recover a signed-out bound account from the device Keychain. No dedicated-browser fallback is used.');
    console.log('IHG search/setup/check reuse the saved session, then attempt saved credentials once. Missing, locked or denied credentials open a human-login tab: keep the command running. Verified manual login completes setup/check; search resumes once. Uncertain password outcomes remain terminal.');
    console.log('Compare: hotel compare --source ihg --source hilton --source marriott --profile NAME --destination Miami --check-in YYYY-MM-DD --check-out YYYY-MM-DD. Repeat --profile in source order for different aliases. An explicit profile is required.');
    console.log("Guests: --rooms 2 --adults 2 means two adults per room. --room-adults 2,1 instead allows unequal adults; --child-ages '[[7],[]]' supplies ages per room. Current IHG native support is one room, 1–4 adults, no children, USD.");
    console.log('Dates: exact check-in/out OR --arrival-from YYYY-MM-DD --arrival-through YYYY-MM-DD --nights 2 (inclusive, at most 31 stays). --weekdays-only excludes Friday/Saturday nights.');
    console.log('JSON: exact-date search returns one hotel result; flexible-date search and compare return per-provider/per-stay outcomes.');
    console.log('Prices: --currency USD --payments cash,points,cash_points --cash-min AMOUNT --cash-max AMOUNT --points-program "IHG One Rewards" --points-max POINTS. Cash budgets cover all rooms and nights; unknown mandatory fees cannot pass a hard budget. IHG cash, points and native Points & Cash have been retrieved live; additional reward-stay cash fees remain unverified and certificates are unsupported.');
    console.log('Coverage: IHG scans one selected property; Hilton defaults to 3 candidates/max10 (further bounded by request budget) before --limit 3 (max 10) displays eligible hotels; --room-limit 3 bounds displayed room types. Cheapest ranking covers only the priced set. Hilton has live one-room cash/points/Points & Money and one two-room cash example; multiroom rewards and complete fees remain unverified. Marriott verifies the selected account for one room and 1–3 adults in USD. The first verified hotel can return refundable cash stay totals with displayed taxes/all fees included and reward Points / Stay with actual cancellation deadlines; reward cash fees and eligibility remain unverified. Other hotels may have nightly-from amounts only.');
    console.log('Ordinary Chrome (Hilton): hotel browser setup --source hilton --profile NAME; load the Hotels extension in your everyday Chrome profile, then auth attach. Subsequent auth setup/check may recover sign-in and open a human login tab if saved credentials are unavailable. Auth login opens manual sign-in; completion is detected automatically.');
    console.log('IHG connection: hotel browser setup --source ihg --profile NAME --transport-source hilton --transport-profile INSTALLED_PROFILE; then auth attach. One-property cash and reward pricing and controlled signed-out Keychain recovery have been observed live; repeated-search reliability remains unverified.');
    console.log('Marriott route: hotel browser setup --source marriott --profile NAME --transport-source hilton --transport-profile INSTALLED_PROFILE; ordinary search reuses the selected account session or saved credentials; auth setup is only needed for explicit credential enrollment. A later signed-out account can use saved-credential recovery.');
    console.log('Hyatt route: hotel browser setup --source hyatt --profile NAME --transport-source hilton --transport-profile INSTALLED_PROFILE; ordinary search reuses the selected account session or saved credentials; auth setup is only needed for explicit credential enrollment. '+hyattPublicCapabilities+'. Use --payments cash,points for both; card amounts are nightly, reconciled room summaries cover the requested stay. Card results survive unavailable room enrichment. Complete cash budgets remain unverified. Scan limit defaults to 40 (max 40).');
    console.log('Legacy profile copying and managed saved-tab preparation are disabled. Connect the extension in your everyday Chrome profile; existing browser data stays untouched.');
    console.log('Visible setup: hotel auth login --source SOURCE --profile NAME opens the fixed provider sign-in page in everyday Chrome. Hilton and IHG detect completion in owned tabs; Marriott and Hyatt use a one-time auth attach after sign-in.');
    return;
  }
  if((values['transport-source']!==undefined||values['transport-profile']!==undefined)&&positionals.join(' ')!=='browser setup')throw new HotelError('INVALID_INPUT');
  // --target only selects the developer probe's fixed target.
  if(values.target!==undefined){
    const allowed:Record<string,string[]>={'dev hyatt-form-probe':['login-form','account-structure','account-overview-structure','login-route'],'dev ihg-ownership-probe':['ownership','recovery-preflight']};
    if(!(allowed[positionals.join(' ')]??[]).includes(values.target))throw new HotelError('INVALID_INPUT');
  }
  if ([values.headed,values.headless,values.background].filter(Boolean).length>1) throw new HotelError('INVALID_INPUT');
  const sessions = new Sessions();
  if (positionals.join(' ') === 'sources') {
    for(const [id,source] of Object.entries(hotelSourceCatalog))console.log(`${id} — ${source.name}; ${id==='hyatt'?hyattPublicCapabilities:hotelProviderAvailable(id as HotelSource)?(id==='ihg'?'ordinary-Chrome one-property cash/points/native Points & Cash observed live; additional reward cash fees and repeated-search reliability unverified; one room, no children':id==='hilton'?'ordinary-Chrome one-room cash/points/Points & Money and one two-room cash example verified live; complete fees and multiroom rewards unverified; children unsupported':'ordinary-Chrome one-room USD nightly-from cash with required selected-account verification; live authenticated acceptance, fees, cancellation and points unverified'):'adapter unavailable; credential enrollment supported'}.`); return;
  }
  if (positionals.join(' ') === 'profiles') {
    console.log(JSON.stringify(sessions.list(values.source ?? ''))); return;
  }
  const searchCommand=positionals.join(' ');
  if(searchCommand==='search'||searchCommand==='compare'){
    if(values['browser-directory']!==undefined||values['clear-saved-tabs'])throw new HotelError('INVALID_INPUT');
    if(searchCommand==='search'&&((parsed.source?.length??0)!==1||(parsed.profile?.length??0)!==1))throw new HotelError('INVALID_COMPARISON');
    const targets=comparisonTargets(parsed.source??[],parsed.profile??[]);
    const occupancy=parseOccupancy({rooms:values.rooms,adults:values.adults,roomAdults:values['room-adults'],childAges:values['child-ages']});
    const payments=parsePayments(values.payments),currency=values.currency??'USD';
    const amount=(value:string|undefined):number|undefined=>{if(value===undefined)return;if(!/^\d+(?:\.\d+)?$/.test(value))throw new HotelError('INVALID_BUDGET');return Number(value);};
    const cashMin=amount(values['cash-min']),cashMax=amount(values['cash-max']),pointsMin=amount(values['points-min']),pointsMax=amount(values['points-max']);
    const hyattOnly=targets.every(target=>target.source==='hyatt');
    const criteria:SearchCriteria={name:values.name,brand:values.brand,scanLimit:values['scan-limit']===undefined?undefined:boundedInteger(values['scan-limit'],1,hyattOnly?40:30),limit:boundedInteger(values.limit??'3',1,10),roomLimit:boundedInteger(values['room-limit']??'3',1,10),budgets:{
      cash:cashMin!==undefined||cashMax!==undefined?{min:cashMin,max:cashMax}:undefined,
      points:pointsMin!==undefined||pointsMax!==undefined?{program:values['points-program']??'',min:pointsMin,max:pointsMax}:undefined,
    }};
    if(values['points-program']!==undefined&&!criteria.budgets?.points)throw new HotelError('INVALID_BUDGET');
    (hyattOnly?validateHyattPublicCriteria:validateCriteria)(criteria);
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
  if(values['verify-access']&&command!=='auth status')throw new HotelError('INVALID_INPUT');
  if(source==='hyatt'&&(command==='auth prepare'||command==='profile migrate'))throw new HotelError('HYATT_PUBLIC_AUTH_UNSUPPORTED');
  // Developer-only, credential-free investigation (HOTEL_DEV_OBSERVATION=1):
  // the login form (default), --target account-structure on the loyalty page, or
  // --target account-overview-structure on the fixed account-overview route, or
  // --target login-route on the fixed traditional-login route opened directly.
  if(command==='dev hyatt-form-probe'){
    if(source!=='hyatt')throw new HotelError('INVALID_INPUT');
    console.log(JSON.stringify(await probeHyattLoginForm(values.profile!,{sessions,target:values.target as 'login-form'|'account-structure'|'account-overview-structure'|'login-route'|undefined})));return;
  }
  // Developer-only, credential-free IHG ownership classification (HOTEL_DEV_OBSERVATION=1).
  if(command==='dev ihg-ownership-probe'){
    if(source!=='ihg')throw new HotelError('INVALID_INPUT');
    console.log(JSON.stringify(await probeIhgOwnership(values.profile!,{sessions,target:values.target as 'ownership'|'recovery-preflight'|undefined})));return;
  }
  // Developer-only IHG recovery preparation (HOTEL_DEV_OBSERVATION=1): exactly one of
  // --inspect (classify the site's sign-out control), --sign-out (click it once) or
  // --sign-in (click the site's own visible Sign In once and observe the session).
  if(command==='dev prepare-recovery'){
    // Hilton (separate adapter): exactly one of --inspect or --sign-out; no structure or sign-in modes.
    if(source==='hilton'){
      if(values['sign-in']||values.structure||Boolean(values.inspect)===Boolean(values['sign-out']))throw new HotelError('INVALID_INPUT');
      console.log(JSON.stringify(await prepareHiltonRecovery(values.profile!,values.inspect?'inspect':'sign-out',{sessions})));return;
    }
    if(source!=='ihg')throw new HotelError('INVALID_INPUT');
    if(values['sign-in']){console.log(JSON.stringify(await activateIhgSignIn(values.profile!,{sessions})));return;}
    if(Boolean(values.inspect)===Boolean(values['sign-out']))throw new HotelError('INVALID_INPUT');
    console.log(JSON.stringify(await prepareIhgRecovery(values.profile!,values.inspect?'inspect':'sign-out',{sessions,...(values.structure?{structure:true}:{})})));return;
  }
  // Developer-only, credential-free Marriott sign-in form shape (HOTEL_DEV_OBSERVATION=1).
  if(command==='dev marriott-form-probe'){
    if(source!=='marriott')throw new HotelError('INVALID_INPUT');
    console.log(JSON.stringify(await probeMarriottLoginForm(values.profile!,{sessions})));return;
  }
  if(values['browser-directory']!==undefined && command!=='browser setup')throw new HotelError('INVALID_INPUT');
  if(['auth prepare'].includes(command)&&source==='marriott')refuseManagedHotelBrowser(source+'-auth-migration-pending');
  if(command==='auth prepare')refuseManagedHotelBrowser('managed-preparation-disabled');
  if(command==='browser setup'){
    if(source==='ihg'){if(values['browser-directory']!==undefined)throw new HotelError('INVALID_INPUT');console.log(await setupIhgOrdinaryRoute(values.profile,values['transport-source'],values['transport-profile'],sessions));return;}
    if(source==='marriott'){if(values['browser-directory']!==undefined)throw new HotelError('INVALID_INPUT');console.log(await setupMarriottPublicRoute(values.profile,values['transport-source'],values['transport-profile'],sessions));return;}
    if(source==='hyatt'){if(values['browser-directory']!==undefined)throw new HotelError('INVALID_INPUT');console.log(await setupHyattPublicRoute(values.profile,values['transport-source'],values['transport-profile'],sessions));return;}
    if(values['transport-source']!==undefined||values['transport-profile']!==undefined)throw new HotelError('INVALID_INPUT');
    const result=await setupHotelBrowser(source,values.profile,{browserDirectory:values['browser-directory'],sessions});
    console.log(result.instructionsText+(result.changed?'Extension files are ready; load them or Reload an existing installation.':'Extension files are unchanged.'));return;
  }
  if(command==='browser open'){
    const url=await openHotelBrowser(source,values.profile,sessions);
    console.log(`Opened the fixed ${label} account sign-in page in everyday Chrome: ${url}\nThis explicit page open does not itself verify sign-in; auth login/check owns verification in a tool-created tab when that source supports it.`);return;
  }
  if(source==='marriott'&&['auth setup','auth attach','auth check'].includes(command)){
    if(values.headed||values.headless||values.background||values['clear-saved-tabs'])throw new HotelError('INVALID_INPUT');
    await connectMarriottAccount(values.profile!,command==='auth check'?'check':command==='auth setup'?'setup':'attach',{sessions,onHumanLogin:message=>console.error(message)});
    console.log(`Marriott profile ${values.profile}: account verified; owned tabs closed.`);return;
  }
  if(source==='marriott'&&command==='auth login'){
    const url=await openHotelBrowser(source,values.profile!,sessions);console.log(`Opened Marriott sign-in in everyday Chrome: ${url}\nAfter signing in, run auth attach once.`);return;
  }
  if(source==='hyatt'&&['auth setup','auth attach','auth check'].includes(command)){
    if(values.headed||values.headless||values.background||values['clear-saved-tabs'])throw new HotelError('INVALID_INPUT');
    await connectHyattAccount(values.profile!,command==='auth attach'?'attach':command==='auth check'?'check':'setup',{sessions,onHumanLogin:message=>console.error(message)});
    console.log(`Hyatt profile ${values.profile}: account verified; owned tabs closed.`);return;
  }
  if(source==='hyatt'&&command==='auth login'){
    await connectHyattAccount(values.profile!,'check',{sessions,onHumanLogin:message=>console.error(message)});
    console.log(`Hyatt profile ${values.profile}: account verified; owned tabs closed.`);return;
  }
  if(source==='ihg'&&['auth setup','auth attach','auth login','auth check'].includes(command)){
    if(values.headed||values.headless||values.background||values['clear-saved-tabs'])throw new HotelError('INVALID_INPUT');
    const action=command==='auth login'?'manual':command==='auth setup'?'setup':command==='auth attach'?'attach':'check';
    const onProgress=(event:import('../../browser-extension/src/hotel/protocol.js').HotelProgress)=>console.error(event==='account-confirmation'?`Confirm the signed-in IHG account for ${values.profile} in the connection page.`:'Complete IHG verification in the owned everyday-Chrome tab. Completion is detected automatically.');
    if(action==='manual'||action==='attach')await connectIhgOrdinaryBrowser(values.profile!,action,{sessions,onProgress});
    else await withIhgRecovery(values.profile!,(expectedContext,signal)=>connectIhgOrdinaryBrowser(values.profile!,action,{sessions,signal,expectedContext,onProgress}),{sessions,completeAfterManual:true});
    console.log(`IHG profile ${values.profile}: account verified; transient tabs closed; one inactive session anchor retained.`);return;
  }
  const extensionRoute=source==='hilton'||hasHotelConnection(source,values.profile,sessions);
  if(command==='auth reauthorize'){
    if((source!=='hilton'&&source!=='ihg'&&source!=='hyatt'&&source!=='marriott')||values.headed||values.headless||values.background||values['clear-saved-tabs'])throw new HotelError('INVALID_INPUT');
    const cleared=source==='ihg'?await reauthorizeIhgRecovery(values.profile,sessions):source==='hyatt'?await reauthorizeHyattRecovery(values.profile,sessions):source==='marriott'?await reauthorizeMarriottRecovery(values.profile,sessions):await reauthorizeHotelRecovery(source,values.profile,sessions);
    console.log(cleared?`${label} profile ${values.profile}: one saved-password recovery attempt reauthorized.`:`${label} profile ${values.profile}: no recovery suppression was present.`);return;
  }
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
  if(['auth status','auth enroll','auth migrate'].includes(command)){
    console.log(await hotelCredentials(command.split(' ')[1] as 'status'|'enroll'|'migrate',source,values.profile,undefined,undefined,{verifyAccess:values['verify-access']}));return;
  }
  if (command === 'profile add') {
    sessions.ensure(values.source!, values.profile);
    console.log(source==='hyatt'?`${label} profile ${values.profile} is ready; configure its existing Chrome transport with browser setup. Account access is not yet verified.`:`${label} profile ${values.profile} is ready; login has not been verified.`); return;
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
    if(tokens){
      const stage=tokens[1]!,elapsedMs=Number(tokens[2]),stageElapsedMs=Number(tokens[3]);
      // This display projection has no nested browser observations to validate.
      if((marriottPublicPriceStages as readonly string[]).includes(stage)&&Number.isSafeInteger(elapsedMs)&&elapsedMs>=0&&elapsedMs<=120000&&Number.isSafeInteger(stageElapsedMs)&&stageElapsedMs>=0&&stageElapsedMs<=elapsedMs)
        publicSuffix=` Stage: ${stage}; elapsed ${(elapsedMs/1000).toFixed(1)}s (stage ${(stageElapsedMs/1000).toFixed(1)}s).`;
    }
  }
  console.error(`${selectedSource?hotelSourceCatalog[selectedSource].label:'Hotel'} ${safe.code}: ${safe.message}${publicSuffix}${safe.code==='DESTINATION_AMBIGUOUS'&&safe.step?' '+safe.step:''}\n${log ? `Diagnostic: ${log}` : 'Diagnostic log could not be written.'}`);
  process.exitCode = 1;
});
