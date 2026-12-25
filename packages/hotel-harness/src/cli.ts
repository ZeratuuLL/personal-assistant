import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {hotelInstallationArguments} from './connector/installation.js';
import { withConnectorStep } from './connector/diagnostics.js';
import { configureExtensionWake,openInChrome } from './connector/wake.js';
import { pageRecords } from './connector/page-budget.js';
import { pathLines,pathRecords } from './connector/path-records.js';
import { hotelCredentials } from './credentials.js';
import { stepLines,validatedStep } from './failure-steps.js';
import { marriottTraceLines,marriottTraceRecords } from './providers/marriott/search-trace.js';
import { runLayer,traceOperations } from './layers/dispatch.js';
import { codeFailure,hotelTrace,slug,traceFailure } from './connector/trace.js';
import { layerJSON,renderLayer } from './layers/render.js';
import { layerArgs } from './layers/request.js';
import { HotelError,Sessions,profilesRoot,validate } from './session.js';
import { isShadow,shadowArguments } from './shadow.js';
import { renderedHotelMessage } from './rendered-message.js';
import { hotelCapabilities,hotelSourceCatalog,isChainSource,isHotelSource,type HotelSource } from './sources.js';

const help=`Hotel search, for agents: browse a provider's site in three levels as a person would, then read points.
Every command names each provider with --source ihg|hilton|marriott|expedia --profile NAME; repeat the pair for up
to three providers (they run in parallel; the output has one section per provider). Copy the --query JSON,
hotel names, room names and rate labels exactly as the previous output prints them; its Next: and Retry:
lines show the exact commands.

  search --destination PLACE --check-in YYYY-MM-DD --check-out YYYY-MM-DD --adults 1-3
         [--currency USD] [--payments cash,points,cash_points] [--max-distance N --distance-unit mi|km]
         [--name TEXT] [--brand TEXT]
         Flexible dates instead of --check-in/--check-out: --arrival-from DATE --arrival-through DATE
         --nights N [--weekdays-only] (one search per arrival date).
         Prints the hotels in the area (name, location, distance, starting price) and the query JSON.
         Prices are read in USD only; another --currency is refused.
  open --query JSON --hotels '[{"source":"ihg","hotel":"NAME"}, ...]'
         Prints each hotel's address, amenities and policies (parking, breakfast, fees) and its room types.
  rooms --query JSON --rooms '[{"source":"ihg","hotel":"NAME","room":"ROOM"}, ...]'
         Prints each room's features and every rate: label, amount and unit, cancellation, payment options.
         Add "verify":["RATE LABEL", ...] to a pair to get the site's deeper detail for rates that an
         earlier rooms command printed; the saved rates are kept and only that detail is read.
  points
         Prints each named account's points balance, read live.

Options for these: --json, --refresh (read live even when a saved result exists),
--page-timeout SECONDS (1-120, default 20: how long one page may take). An item whose page took longer
prints "timed out", the others stand, and its Retry: line suggests a longer --page-timeout; decide
whether a longer wait is worth it.
Exactly the same command within 60 minutes is answered from the saved result and loads no page; a new
place or new dates start again at search. When an open or rooms list is read only in part, just the
items read are saved, under a request for those items alone: repeating the original list reads it live
again, while the printed Retry: line names only the items not read. One room, 1-3 adults, no children. Nothing is booked.

Each command signs in by itself. If its result says the user must sign in in the tab it opened, tell the
user and wait; the command carries on once the sign-in is done.

expedia is not a chain: it answers search only, from Expedia's own service (no Chrome), with each hotel's
cash price for the whole stay and its booking link. Nothing of it is saved, so --refresh and --page-timeout
do not apply. In open, rooms or points, without cash in --payments, or with --brand, a --name over 100
characters or a --max-distance other than 1-200 whole km, its section says EXPEDIA_UNSUPPORTED and the other
providers continue. If Expedia asks for a verification code, the command says so, a dialog on this Mac asks
the user for the code, and the command carries on.

Setup: sources | profiles --source SOURCE | profile add --source SOURCE --profile NAME`;

let selectedSource:HotelSource|undefined;
/** A layered command's trace identity (request trace, trace.ts); setup commands are not traced. */
let traced:{source:string;operation:string}|undefined;
/** Stage records kept in memory by a provider (Marriott's search trace), forwarded to the request
 * trace at the command's end, success included: closed tokens and integers only, never its
 * channel, shape or page-view text. */
function traceStageRecords(operation:string):void{
  try{
    const token=(value:unknown)=>typeof value==='string'?slug(value.toLowerCase().replace(/_/g,'-')):undefined;
    for(const record of marriottTraceRecords()){
      const counts:Record<string,number>={at:record.at,...record.over?{over:1}:{}};
      for(const key of ['page','cards','shells','expected','priced','polls','scrolls'] as const)if(record[key]!==undefined)counts[key]=record[key]!;
      hotelTrace({source:'marriott',operation,stage:['shape','page-view','detail-view','end'].includes(record.step)?'read':'search',step:'marriott-'+record.step,phase:'point',
        cause:token(record.name)??token(record.method)??token(record.unmet)??token(record.outcome),error:token(record.code),dur:record.ms,counts});
    }
  }catch{/* tracing only */}
}
/** Where a failed command's diagnostic file goes, created private (0700): `<repo parent>/pa-worktrees/run/debug`
 * (or the sibling `run/debug` when the repository is itself a worktree under `pa-worktrees`) when that `run`
 * directory exists and belongs to this user's home; else `runs/debug` beside the profile root. Never the OS temp dir. */
function diagnosticDirectory():string{
  let directory=path.join(path.dirname(profilesRoot),'runs','debug');
  try{
    let dir=path.dirname(fileURLToPath(import.meta.url));
    while(!fs.existsSync(path.join(dir,'package.json'))&&path.dirname(dir)!==dir)dir=path.dirname(dir);
    const parent=path.dirname(dir),home=os.homedir()+path.sep;
    const candidates=[path.join(parent,'pa-worktrees','run'),...path.basename(parent)==='pa-worktrees'?[path.join(parent,'run')]:[]];
    const found=candidates.find(candidate=>candidate.startsWith(home)&&fs.statSync(candidate,{throwIfNoEntry:false})?.isDirectory());
    if(found)directory=path.join(found,'debug');
  }catch{/* the default */}
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  return directory;
}
/** UTC, filename-safe, millisecond resolution. */
const runStamp=(date=new Date()):string=>date.toISOString().replace(/[-:]/g,'').replace(/\.(\d{3})Z$/,'.$1Z');
async function main(): Promise<void> {
  const installation=hotelInstallationArguments(process.argv.slice(2)),argv=shadowArguments(installation);
  // Wake on connect failure (connector/wake.ts): only this entry opens Chrome, never under the test runner and never in a shadow.
  if(!process.env.NODE_TEST_CONTEXT&&!isShadow())configureExtensionWake({open:openInChrome,note:line=>console.error(line)});
  const {values:parsed, positionals} = parseArgs({args:argv,allowPositionals: true, options: {
    currency:{type:'string'},payments:{type:'string'},'max-distance':{type:'string'},'distance-unit':{type:'string'},'arrival-from':{type:'string'},'arrival-through':{type:'string'},nights:{type:'string'},'weekdays-only':{type:'boolean'},
    destination: {type:'string'}, 'check-in':{type:'string'}, 'check-out':{type:'string'}, adults:{type:'string'}, name:{type:'string'}, brand:{type:'string'}, refresh:{type:'boolean'}, json:{type:'boolean'},
    source: {type: 'string',multiple:true}, profile: {type: 'string',multiple:true}, help: {type: 'boolean'}, 'verify-access':{type:'boolean'},
    query:{type:'string'},hotels:{type:'string'},rooms:{type:'string'},'page-timeout':{type:'string'},
  }});
  const values={...parsed,source:parsed.source?.[0],profile:parsed.profile?.[0]};
  if(isHotelSource(values.source))selectedSource=values.source;
  if (values.help || !positionals.length) { console.log(help); return; }
  const sessions = new Sessions();
  if (positionals.join(' ') === 'sources') {
    for(const source of Object.keys(hotelSourceCatalog) as HotelSource[])console.log(`${source} — ${hotelSourceCatalog[source].name}; USD, ${hotelCapabilities[source].payments.join('/')}; ${isChainSource(source)?'ordinary Chrome':'its own service (no Chrome), search only with booking links'}, one room, 1–3 adults, no children.`); return;
  }
  if (positionals.join(' ') === 'profiles') {
    console.log(JSON.stringify(sessions.list(values.source ?? ''))); return;
  }
  const command=positionals.join(' ');
  if(installation.target&&!['search','open','rooms','points'].includes(command))throw new HotelError('INVALID_INPUT');
  if(['search','open','rooms','points'].includes(command)){
    const sources=parsed.source??[];
    // Expedia has no tab to hide, and its verification code asks in a dialog on this Mac.
    if(isShadow()&&!sources.every(source=>isHotelSource(source)&&isChainSource(source)))throw new HotelError('INVALID_INPUT');
    traced={source:sources.length===1&&isHotelSource(sources[0])?sources[0]:'hotel',operation:traceOperations[command as keyof typeof traceOperations]};
    hotelTrace({...traced,stage:'result',step:'command',phase:'start',counts:{sources:sources.length}});
    const args=layerArgs(command,parsed);
    const sections=await runLayer(args,{target:installation.target??'recorded'});
    console.log(values.json?JSON.stringify(layerJSON(args.command,sections),null,2):renderLayer(args.command,sections));
    if(sections.every(section=>!section.parts.length))process.exitCode=1;
    const failed=sections.filter(section=>section.failure||section.timedOut?.length).length;
    traceStageRecords(traced.operation);
    hotelTrace({...traced,stage:'result',step:'command',phase:'end',outcome:process.exitCode===1?'failed':failed?'partial':'completed',counts:{sections:sections.length,failed}});
    return;
  }
  if((parsed.source?.length??0)>1||(parsed.profile?.length??0)>1)throw new HotelError('INVALID_INPUT');
  validate(values.source, values.profile);
  if(!isHotelSource(values.source))throw new HotelError('INVALID_INPUT');
  const source=values.source,label=hotelSourceCatalog[source].label;
  if(values['verify-access']&&command!=='auth status')throw new HotelError('INVALID_INPUT');
  if(!['auth status','auth enroll','auth migrate','profile add'].includes(command))throw new HotelError('INVALID_INPUT');
  // These set up a chain's saved password and Chrome profile. Expedia has neither here; nothing is created for it.
  if(!isChainSource(source)){
    const refused=new HotelError('INVALID_INPUT','expedia-setup');
    refused.message='Expedia has no hotel auth or profile add command: its profile and contact are set up once by the device owner with the flight tool, and hotel searches use that profile.';
    throw refused;
  }
  if (command === 'profile add') {
    const selection=sessions.select(source,values.profile),pinned=sessions.pinned(selection);
    await pinned.locked(source,selection.profile,async()=>{});
    console.log(`${label} profile ${selection.canonicalAlias} is ready; login has not been verified.`); return;
  }
  console.log(await hotelCredentials(command.split(' ')[1] as 'status'|'enroll'|'migrate',source,values.profile,{verifyAccess:values['verify-access']}));
}
main().catch(error => {
  const safe = withConnectorStep(error instanceof HotelError ? error : new HotelError(typeof error?.code==='string'&&error.code.startsWith('ERR_PARSE_ARGS')?'INVALID_INPUT':'BROWSER_ERROR'));
  let log = '';
  // A failure step reaches the diagnostic and stderr only as a complete step of its closed grammar.
  const diagnosticStep = validatedStep(safe.step);
  try {
    const directory = diagnosticDirectory();
    log = path.join(directory, `${selectedSource ?? 'hotel'}-${runStamp()}-diagnostic.json`);
    // Contract 4b: this process's bounded, value-free page records (closed classes, durations, counts).
    const pages=pageRecords();
    // Why each provider's sign-in took its path: closed classes only (proof verdicts, veto cause, saved outcome, human code).
    const paths=pathRecords();
    // Where a Marriott search spent its time: closed tokens and integers only (search-trace.ts).
    const marriottSearch=marriottTraceRecords();
    fs.writeFileSync(log, JSON.stringify({source:selectedSource, code: safe.code, step:diagnosticStep, explanation: renderedHotelMessage(safe.message), capturedAt: new Date().toISOString(), ...pages.length?{pages}:{}, ...paths.length?{paths}:{}, ...marriottSearch.length?{marriottSearch}:{}}), {mode: 0o600});
  } catch { /* Preserve the original error even when diagnostics cannot be written. */ }
  if(traced){
    traceStageRecords(traced.operation);
    traceFailure({...traced,stage:'result',step:'command',phase:'end'},codeFailure(safe.code,diagnosticStep));
  }
  const lines=stepLines(selectedSource,diagnosticStep),publicSuffix=lines.length?' '+lines.join('. ')+'.':'';
  try{for(const line of pathLines())console.error(line);}catch{/* diagnostics only */}
  try{for(const line of marriottTraceLines())console.error(line);}catch{/* diagnostics only */}
  console.error(`${selectedSource?hotelSourceCatalog[selectedSource].label:'Hotel'} ${safe.code}: ${renderedHotelMessage(safe.message)}${publicSuffix}\n${log ? `Diagnostic: ${log}` : 'Diagnostic log could not be written.'}`);
  process.exitCode = 1;
});
