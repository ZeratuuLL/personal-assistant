import {setupIhgOrdinaryRoute,connectIhgOrdinaryBrowser,reauthorizeIhgRecovery} from './ihg-browser-account.js';
import {refuseManagedHotelBrowser} from './ordinary-only.js';
import {marriottPublicPriceStages} from '../../browser-extension/src/hotel/providers/marriott/protocol.js';
import {setupMarriottPublicRoute} from './marriott-public-route.js';
import {connectMarriottAccount,reauthorizeMarriottRecovery} from './marriott-account-connect.js';
import {parseOccupancy,parsePayments,boundedInteger,expandStays,comparisonTargets,validateCriteria} from './request.js';
import {compareHotels,comparisonJSON,renderComparison} from './comparison.js';
import type {SearchCriteria} from './types.js';
import {hasHotelConnection,setupHotelBrowser,openHotelBrowser,connectHotelBrowser,reauthorizeHotelRecovery} from './browser-connection.js';
import {hotelSourceCatalog,isHotelSource,type HotelSource} from './sources.js';
import {withIhgRecovery} from './recovery.js';
import {hotelCredentials} from './credentials.js';
import {searchHotels,renderHotels,hotelJSON} from './search.js';
import {parseArgs} from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {HotelError,Sessions,validate} from './session.js';

let selectedSource:HotelSource|undefined;
async function main(): Promise<void> {
  const {values:parsed, positionals} = parseArgs({allowPositionals: true, options: {
    rooms:{type:'string'},'room-adults':{type:'string'},'child-ages':{type:'string'},currency:{type:'string'},payments:{type:'string'},'scan-limit':{type:'string'},'cash-min':{type:'string'},'cash-max':{type:'string'},'points-min':{type:'string'},'points-max':{type:'string'},'points-program':{type:'string'},'arrival-from':{type:'string'},'arrival-through':{type:'string'},nights:{type:'string'},'weekdays-only':{type:'boolean'},
    destination: {type:'string'}, 'check-in':{type:'string'}, 'check-out':{type:'string'}, adults:{type:'string'}, name:{type:'string'}, brand:{type:'string'}, limit:{type:'string'}, 'room-limit':{type:'string'}, refresh:{type:'boolean'}, json:{type:'boolean'},
    'transport-source':{type:'string'},'transport-profile':{type:'string'},'browser-directory':{type:'string'}, from:{type:'string'}, source: {type: 'string',multiple:true}, profile: {type: 'string',multiple:true}, help: {type: 'boolean'}, headed: {type: 'boolean'}, headless: {type:'boolean'}, background: {type:'boolean'}, 'clear-saved-tabs': {type:'boolean'}, 'verify-access':{type:'boolean'},
  }});
  const values={...parsed,source:parsed.source?.[0],profile:parsed.profile?.[0]};
  if(isHotelSource(values.source))selectedSource=values.source;
  if (values.help || !positionals.length) {
    console.log('hotel sources | profiles --source SOURCE | profile add --source SOURCE --profile NAME\nConnection: browser setup --source SOURCE --profile NAME [--transport-source hilton --transport-profile INSTALLED_PROFILE]\nAccount: auth attach|setup|login|check|reauthorize|status|enroll|migrate --source SOURCE --profile NAME\nSearch: search --source SOURCE --profile NAME --destination PLACE --check-in YYYY-MM-DD --check-out YYYY-MM-DD [--adults 1] [--payments cash,points] [--json]\nCompare: compare --source ihg --source hilton --source marriott --profile NAME with the same search options.\nSources: ihg, hilton, marriott. One room, 1–3 adults, no children. Ordinary Chrome only. Session first, then one saved-credential recovery attempt, then human login. Unknown password outcomes remain terminal.\nPrices retain observed fees and cancellation terms; unverified charges and incomplete coverage are labelled. No booking is performed.');
    return;
  }
  if((values['transport-source']!==undefined||values['transport-profile']!==undefined)&&positionals.join(' ')!=='browser setup')throw new HotelError('INVALID_INPUT');
  if ([values.headed,values.headless,values.background].filter(Boolean).length>1) throw new HotelError('INVALID_INPUT');
  if(values.headed||values.headless||values.background||values['clear-saved-tabs'])refuseManagedHotelBrowser('managed-mode-disabled');
  const sessions = new Sessions();
  if (positionals.join(' ') === 'sources') {
    for(const [id,source] of Object.entries(hotelSourceCatalog))console.log(`${id} — ${source.name}; ${id==='hilton'?'requested currency, cash/points/cash_points':id==='ihg'?'USD, cash/points/cash_points':'USD, cash/points'}; ordinary Chrome, one room, 1–3 adults, no children.`); return;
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
  if(!isHotelSource(values.source))throw new HotelError('INVALID_INPUT');
  const source=values.source,label=hotelSourceCatalog[source].label;
  const command = positionals.join(' ');
  if(values['verify-access']&&command!=='auth status')throw new HotelError('INVALID_INPUT');
  if(values['browser-directory']!==undefined && command!=='browser setup')throw new HotelError('INVALID_INPUT');
  if(command==='browser setup'){
    if(source==='ihg'){if(values['browser-directory']!==undefined)throw new HotelError('INVALID_INPUT');console.log(await setupIhgOrdinaryRoute(values.profile,values['transport-source'],values['transport-profile'],sessions));return;}
    if(source==='marriott'){if(values['browser-directory']!==undefined)throw new HotelError('INVALID_INPUT');console.log(await setupMarriottPublicRoute(values.profile,values['transport-source'],values['transport-profile'],sessions));return;}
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
    if((source!=='hilton'&&source!=='ihg'&&source!=='marriott')||values.headed||values.headless||values.background||values['clear-saved-tabs'])throw new HotelError('INVALID_INPUT');
    const cleared=source==='ihg'?await reauthorizeIhgRecovery(values.profile,sessions):source==='marriott'?await reauthorizeMarriottRecovery(values.profile,sessions):await reauthorizeHotelRecovery(source,values.profile,sessions);
    console.log(cleared?`${label} profile ${values.profile}: one saved-password recovery attempt reauthorized.`:`${label} profile ${values.profile}: no recovery suppression was present.`);return;
  }
  if(command==='auth attach'||(extensionRoute&&['auth setup','auth login','auth check'].includes(command))){
    if(values.headed||values.headless||values.background||values['clear-saved-tabs'])throw new HotelError('INVALID_INPUT');
    const action=command==='auth login'?'manual':command==='auth setup'?'setup':command==='auth attach'?'attach':'check';
    await connectHotelBrowser(source,values.profile,action,{sessions,onProgress:event=>console.error(event==='account-confirmation'?`Confirm the masked ${label} account for ${values.profile} in the connection page.`:`Complete ${label} sign-in in the owned browser tab. Completion is detected automatically.`)});
    console.log(`${label} profile ${values.profile}: account verified; owned tabs closed.`);return;
  }
  if(command==='profile migrate')refuseManagedHotelBrowser('managed-migration-disabled');
  if(['auth status','auth enroll','auth migrate'].includes(command)){
    console.log(await hotelCredentials(command.split(' ')[1] as 'status'|'enroll'|'migrate',source,values.profile,undefined,undefined,{verifyAccess:values['verify-access']}));return;
  }
  if (command === 'profile add') {
    sessions.ensure(values.source!, values.profile);
    console.log(`${label} profile ${values.profile} is ready; login has not been verified.`); return;
  }
  throw new HotelError('INVALID_INPUT');
}
main().catch(error => {
  const safe = error instanceof HotelError ? error : new HotelError(typeof error?.code==='string'&&error.code.startsWith('ERR_PARSE_ARGS')?'INVALID_INPUT':'BROWSER_ERROR');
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
