import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { marriottPublicPriceStages } from './providers/marriott/protocol.js';
import { hotelConnectorSetup } from './browser-connection.js';
import { accountStepLines,compareHotels,comparisonJSON,renderComparison,validatedAccountStep } from './comparison.js';
import { debugEnabled,defaultDebugDir,ensureDebugDir,finishDebug,runStamp,startDebug } from './connector/debug-log.js';
import { connectorStepLines,withConnectorStep } from './connector/diagnostics.js';
import { configureExtensionWake,openInChrome } from './connector/wake.js';
import { pageRecords,pageStepLines } from './connector/page-budget.js';
import { pathLines,pathRecords } from './connector/path-records.js';
import { hotelCredentials } from './credentials.js';
import { hotelProvider } from './providers/index.js';
import { ihgErrorDisplay } from './providers/ihg/errors.js';
import { marriottErrorDisplay } from './providers/marriott/errors.js';
import { marriottTraceLines,marriottTraceRecords } from './providers/marriott/search-trace.js';
import { boundedInteger,comparisonTargets,expandStays,parseMaxDistance,parseOccupancy,parsePayments,validateCriteria } from './request.js';
import { hotelJSON,renderHotels,searchHotels } from './search.js';
import { runLayer } from './layers/dispatch.js';
import { layerJSON,renderLayer } from './layers/render.js';
import { layerArgs } from './layers/request.js';
import { HotelError,Sessions,validate } from './session.js';
import { hotelSourceCatalog,isHotelSource,type HotelSource } from './sources.js';
import type { SearchCriteria } from './types.js';

let selectedSource:HotelSource|undefined;
let debugDir:string|undefined;
/** `--debug`: the run log's path, printed once at the end (stderr). */
function endDebug(code?:string):void{
  try{const file=finishDebug({code,marriottSearch:marriottTraceRecords()});if(file)console.error(`Debug log: ${file}`);}catch{/* diagnostics only */}
}
async function main(): Promise<void> {
  const {values:parsed, positionals} = parseArgs({allowPositionals: true, options: {
    currency:{type:'string'},payments:{type:'string'},'max-distance':{type:'string'},'distance-unit':{type:'string'},'cash-min':{type:'string'},'cash-max':{type:'string'},'points-min':{type:'string'},'points-max':{type:'string'},'points-program':{type:'string'},'arrival-from':{type:'string'},'arrival-through':{type:'string'},nights:{type:'string'},'weekdays-only':{type:'boolean'},
    destination: {type:'string'}, 'check-in':{type:'string'}, 'check-out':{type:'string'}, adults:{type:'string'}, name:{type:'string'}, brand:{type:'string'}, limit:{type:'string'}, 'room-limit':{type:'string'}, refresh:{type:'boolean'}, json:{type:'boolean'}, 'all-rates':{type:'boolean'},
    source: {type: 'string',multiple:true}, profile: {type: 'string',multiple:true}, help: {type: 'boolean'}, 'verify-access':{type:'boolean'}, debug:{type:'boolean'}, 'debug-dir':{type:'string'},
    query:{type:'string'},hotels:{type:'string'},rooms:{type:'string'},
  }});
  const values={...parsed,source:parsed.source?.[0],profile:parsed.profile?.[0]};
  if(isHotelSource(values.source))selectedSource=values.source;
  debugDir=values['debug-dir'];
  if (values.help || !positionals.length) {
    console.log('hotel sources | profiles --source SOURCE | profile add --source SOURCE --profile NAME\nConnection: browser setup --profile NAME (one Hotels extension connection for the Hilton, IHG and Marriott profiles named NAME)\nAccount: auth login|check|status|enroll|migrate --source SOURCE --profile NAME\nSearch: search --source SOURCE --profile NAME --destination PLACE --check-in YYYY-MM-DD --check-out YYYY-MM-DD [--adults 1] [--payments cash,points] [--max-distance NUMBER --distance-unit mi|km] [--all-rates] [--room-limit N (room types with --all-rates; implies it)] [--json] [--debug [--debug-dir DIR]]\nLayered (in development; --source/--profile repeated per provider): layered search --destination PLACE --check-in YYYY-MM-DD --check-out YYYY-MM-DD --adults N | layered open --query JSON --hotels JSON | layered rooms --query JSON --rooms JSON | layered points.\nCompare: compare --source ihg --source hilton --source marriott --profile NAME with the same search options. Distance applies independently to all targets.\nSources: ihg, hilton, marriott. One room, 1–3 adults, no children. Ordinary Chrome only. Every live call uses the current saved session, at most one Keychain password attempt on positive signed-out evidence, then one bounded human sign-in when needed. There is no hold or automatic retry.\nPrices retain observed fees and cancellation terms; unverified charges and incomplete coverage are labelled. No booking is performed.');
    return;
  }
  const sessions = new Sessions();
  if (positionals.join(' ') === 'sources') {
    for(const provider of (Object.keys(hotelSourceCatalog) as HotelSource[]).map(hotelProvider))console.log(`${provider.source} — ${hotelSourceCatalog[provider.source].name}; ${provider.capabilities.currency==='requested'?'requested currency':'USD'}, ${provider.capabilities.payments.join('/')}; ordinary Chrome, one room, 1–3 adults, no children.`); return;
  }
  if (positionals.join(' ') === 'profiles') {
    console.log(JSON.stringify(sessions.list(values.source ?? ''))); return;
  }
  if(positionals[0]==='layered'){
    const command=positionals.slice(1).join(' '),args=layerArgs(command,parsed);
    if(values.debug)startDebug({dir:values['debug-dir']??defaultDebugDir(),sources:parsed.source??[],command});
    else if(values['debug-dir']!==undefined)throw new HotelError('INVALID_INPUT');
    const sections=await runLayer(args);
    console.log(values.json?JSON.stringify(layerJSON(args.command,sections),null,2):renderLayer(args.command,sections));
    if(sections.every(section=>!section.parts.length))process.exitCode=1;
    endDebug();
    return;
  }
  const searchCommand=positionals.join(' ');
  if(searchCommand==='search'||searchCommand==='compare'){
    if(searchCommand==='search'&&((parsed.source?.length??0)!==1||(parsed.profile?.length??0)!==1))throw new HotelError('INVALID_COMPARISON');
    const targets=comparisonTargets(parsed.source??[],parsed.profile??[]);
    const maxDistanceKm=parseMaxDistance(values['max-distance'],values['distance-unit']);
    const occupancy=parseOccupancy(values.adults);
    const payments=parsePayments(values.payments),currency=values.currency??'USD';
    const amount=(value:string|undefined):number|undefined=>{if(value===undefined)return;if(!/^\d+(?:\.\d+)?$/.test(value))throw new HotelError('INVALID_BUDGET');return Number(value);};
    const cashMin=amount(values['cash-min']),cashMax=amount(values['cash-max']),pointsMin=amount(values['points-min']),pointsMax=amount(values['points-max']);
    const criteria:SearchCriteria={name:values.name,brand:values.brand,maxDistanceKm,limit:boundedInteger(values.limit??'3',1,10),roomLimit:values['room-limit']===undefined?undefined:boundedInteger(values['room-limit'],1,10),budgets:{
      cash:cashMin!==undefined||cashMax!==undefined?{min:cashMin,max:cashMax}:undefined,
      points:pointsMin!==undefined||pointsMax!==undefined?{program:values['points-program']??'',min:pointsMin,max:pointsMax}:undefined,
    }};
    if(values['points-program']!==undefined&&!criteria.budgets?.points)throw new HotelError('INVALID_BUDGET');
    validateCriteria(criteria);
    const stays={checkIn:values['check-in'],checkOut:values['check-out'],arrivalFrom:values['arrival-from'],arrivalThrough:values['arrival-through'],nights:values.nights===undefined?undefined:boundedInteger(values.nights,1,365),weekdaysOnly:values['weekdays-only']};
    const options={refresh:values.refresh};
    // `--debug`: redacted public payloads and private-call shapes (connector/debug-log.ts).
    if(values.debug)startDebug({dir:values['debug-dir']??defaultDebugDir(),sources:parsed.source??[],command:searchCommand});
    else if(values['debug-dir']!==undefined)throw new HotelError('INVALID_INPUT');
    if(searchCommand==='search'&&stays.checkIn!==undefined){
      const stay=expandStays(stays)[0]!;
      const result=await searchHotels({...targets[0]!,...stay,destination:values.destination??'',occupancy,currency,payments},{...criteria,...options});
      const display={...criteria,allRates:values['all-rates']};
      console.log(values.json?JSON.stringify(hotelJSON(result,display),null,2):renderHotels(result,display));
    }else {
      const result=await compareHotels({targets,destination:values.destination??'',occupancy,currency,payments,stays,criteria},options);
      const display={allRates:values['all-rates']};
      console.log(values.json?JSON.stringify(comparisonJSON(result,display),null,2):renderComparison(result,display));
      if(result.outcomes.every(outcome=>outcome.status!=='success'))process.exitCode=1;
    }
    endDebug();
    return;
  }
  if(values.debug||values['debug-dir']!==undefined)throw new HotelError('INVALID_INPUT');
  if((parsed.source?.length??0)>1||(parsed.profile?.length??0)>1)throw new HotelError('INVALID_INPUT');
  if(positionals.join(' ')==='browser setup'){
    // One neutral connection serves every provider's same-name profile; it names no source.
    if(values.source!==undefined||values['verify-access']||!values.profile)throw new HotelError('INVALID_INPUT');
    console.log((await hotelConnectorSetup(values.profile,{sessions})).text);return;
  }
  validate(values.source, values.profile);
  if(!isHotelSource(values.source))throw new HotelError('INVALID_INPUT');
  const source=values.source,label=hotelSourceCatalog[source].label;
  const command = positionals.join(' ');
  if(values['verify-access']&&command!=='auth status')throw new HotelError('INVALID_INPUT');
  const provider=hotelProvider(source);
  if(command==='auth login'||command==='auth check'){
    console.log(await provider.account.connect(values.profile,command==='auth login'?'login':'check',{sessions,onHumanLogin:message=>console.error(message)}));return;
  }
  if(['auth status','auth enroll','auth migrate'].includes(command)){
    console.log(await hotelCredentials(command.split(' ')[1] as 'status'|'enroll'|'migrate',source,values.profile,{verifyAccess:values['verify-access']}));return;
  }
  if (command === 'profile add') {
    sessions.ensure(values.source!, values.profile);
    console.log(`${label} profile ${values.profile} is ready; login has not been verified.`); return;
  }
  throw new HotelError('INVALID_INPUT');
}
// Wake on connect failure (connector/wake.ts): only this entry opens Chrome, and never under the test runner.
if(!process.env.NODE_TEST_CONTEXT)configureExtensionWake({open:openInChrome,note:line=>console.error(line)});
main().catch(error => {
  const safe = withConnectorStep(error instanceof HotelError ? error : new HotelError(typeof error?.code==='string'&&error.code.startsWith('ERR_PARSE_ARGS')?'INVALID_INPUT':'BROWSER_ERROR'));
  let log = '';
  // A Hilton or Marriott account step reaches the diagnostic only if it is a complete step of its closed grammar.
  const diagnosticStep = validatedAccountStep(safe.step);
  try {
    // The run's debug directory (`--debug-dir`, else the default), never the OS temp dir.
    const directory = ensureDebugDir(debugDir ?? defaultDebugDir());
    log = path.join(directory, `${selectedSource ?? 'hotel'}-${runStamp()}-diagnostic.json`);
    // Contract 4b: this process's bounded, value-free page records (closed classes, durations, counts).
    const pages=pageRecords();
    // Why each provider's sign-in took its path: closed classes only (proof verdicts, veto cause, saved outcome, human code).
    const paths=pathRecords();
    // Where a Marriott search spent its time: closed tokens and integers only (search-trace.ts).
    const marriottSearch=marriottTraceRecords();
    fs.writeFileSync(log, JSON.stringify({source:selectedSource, code: safe.code, step:diagnosticStep, explanation: safe.message, capturedAt: new Date().toISOString(), ...pages.length?{pages}:{}, ...paths.length?{paths}:{}, ...marriottSearch.length?{marriottSearch}:{}}), {mode: 0o600});
  } catch { /* Preserve the original error even when diagnostics cannot be written. */ }
  let publicSuffix='';
  if(selectedSource==='marriott'&&safe.step){
    const tokens=safe.step.match(/(?:^| \| )marriott-public-[a-z-]+:stage=([a-z-]+)$/);
    if(tokens){
      const stage=tokens[1]!;
      // This display projection has no nested browser observations to validate.
      if((marriottPublicPriceStages as readonly string[]).includes(stage))
        publicSuffix=` Stage: ${stage}.`;
    }
  }
  // Marriott account steps print only through the closed grammar below (phase, method and class enums).
  if(selectedSource==='marriott'&&safe.step?.startsWith('marriott-account-')){const lines=marriottErrorDisplay(safe.step);if(lines.length)publicSuffix=' '+lines.join('. ')+'.';}
  // Hilton account steps print only through their closed grammar (phase, method, code, stage and document enums, one count).
  if(selectedSource==='hilton'){const lines=accountStepLines(safe.step);if(lines.length)publicSuffix=' '+lines.join('. ')+'.';}
  // Only a step matching the closed IHG grammar is printed (enums and counts only);
  // every IHG step, ambiguity included, goes through this display alone.
  if(selectedSource==='ihg'){const lines=ihgErrorDisplay(safe.step);if(lines.length)publicSuffix=' '+lines.join('. ')+'.';}
  // A connector boundary step prints only through its closed grammar (phase, method and code enums).
  {const lines=connectorStepLines(diagnosticStep);if(lines.length)publicSuffix=' '+lines.join('. ')+'.';}
  // A page timeout step prints only through its closed grammar (page kind and phase enums).
  {const lines=pageStepLines(diagnosticStep);if(lines.length)publicSuffix=' '+lines.join('. ')+'.';}
  try{for(const line of pathLines())console.error(line);}catch{/* diagnostics only */}
  try{for(const line of marriottTraceLines())console.error(line);}catch{/* diagnostics only */}
  console.error(`${selectedSource?hotelSourceCatalog[selectedSource].label:'Hotel'} ${safe.code}: ${safe.message}${publicSuffix}${safe.code==='DESTINATION_AMBIGUOUS'&&safe.step&&selectedSource!=='ihg'&&!safe.step.startsWith('marriott-account')&&!safe.step.startsWith('hilton-account')&&!safe.step.startsWith('connector')&&!safe.step.startsWith('page-')?' '+safe.step:''}\n${log ? `Diagnostic: ${log}` : 'Diagnostic log could not be written.'}`);
  if(debugEnabled())endDebug(safe.code);
  process.exitCode = 1;
});
