import { startRecord } from '../../../../expedia/src/evidence.js';
import { ExpediaError,failureKind,searchStays,mailboxSignInLine,type AccessFailureKind,type AccessOptions } from '../../../../expedia/src/index.js';
import { HotelError } from '../../errors.js';
import { LayerError } from '../../layers/names.js';
import type { LayerReader } from '../../layers/reader.js';
import type { LayerCommand,LayerQuery } from '../../layers/request.js';
import { Sessions } from '../../session.js';
import { hotelCapabilities } from '../../sources.js';
import { hotelTrace } from '../../connector/trace.js';
import { commandSignal } from '../connector-run.js';
import { toPage,toRequest,unsupported } from './map.js';

/** Expedia as a hotel source: one cash search of its own service per stay, through the shared Expedia
 * component (`packages/expedia`), which proves the profile's saved access, recovers it inside this
 * request when Expedia calls it absent or expired, and sends the search once. Nothing here opens
 * Chrome, uses the Hotels connector, creates a profile, enrolls a contact or saves a result. */

const capabilities=hotelCapabilities.expedia;
/** Why Expedia cannot serve the command as asked, as its own failure: another command than search, no
 * cash price asked for, or a filter its service cannot take exactly (`map.ts`). The dispatch checks
 * this before any saved result, name, profile or access. */
export function expediaRefusal(command:LayerCommand,queries:LayerQuery[]):HotelError|undefined {
 const reason=!capabilities.views.includes(command)?`Expedia has no ${command} command; it answers search only.`
  :queries.map(query=>query.payments.some(kind=>capabilities.payments.includes(kind))?unsupported(query):'Expedia reads cash prices only; include cash in --payments.').find(reason=>reason!==undefined);
 return reason===undefined?undefined:new LayerError('EXPEDIA_UNSUPPORTED',reason);
}

/** The agreed failure code of every closed kind the shared access functions reject with. A rate limit,
 * a refusal and an outage stay themselves; only Expedia calling the access expired is SIGNED_OUT. */
const codes:Record<AccessFailureKind,HotelError['code']>={
 'setup-required':'CREDENTIAL_SETUP_REQUIRED','keychain-locked':'CREDENTIAL_LOCKED','invalid-record':'CREDENTIAL_INVALID_PAYLOAD',busy:'PROFILE_BUSY',
 'lock-lost':'EXPEDIA_STORE_FAILED',timeout:'EXPEDIA_STORE_FAILED',conflict:'EXPEDIA_STORE_FAILED','store-unavailable':'EXPEDIA_STORE_FAILED',closed:'EXPEDIA_STORE_FAILED',
 cancelled:'LOGIN_CANCELLED','login-timeout':'LOGIN_TIMEOUT','verification-failed':'EXPEDIA_VERIFICATION_FAILED','verification-pending':'EXPEDIA_VERIFICATION_PENDING','email-check-required':'EXPEDIA_EMAIL_CHECK_REQUIRED',
 'verification-required':'SIGNED_OUT','mail-sign-in-unfinished':'EXPEDIA_GOOGLE_SIGN_IN_UNFINISHED','mailbox-required':'EXPEDIA_MAILBOX_REQUIRED','mailbox-unreadable':'EXPEDIA_MAILBOX_UNREADABLE','code-email-missing':'EXPEDIA_CODE_EMAIL_NOT_FOUND','code-email-unread':'EXPEDIA_CODE_EMAIL_UNREADABLE','access-expired':'SIGNED_OUT','identity-mismatch':'PROFILE_MISMATCH',
 'rate-limited':'EXPEDIA_RATE_LIMITED',refused:'EXPEDIA_ACCESS_REFUSED',unavailable:'EXPEDIA_UNAVAILABLE',network:'EXPEDIA_NETWORK_ERROR',
 'invalid-request':'INVALID_SEARCH','ambiguous-destination':'DESTINATION_AMBIGUOUS',unexpected:'UNEXPECTED_RESPONSE',
};
/** A rejection of the shared access as this utility's failure. A known kind keeps the shared component's
 * own fixed sentence, which names no contact, token, code, tenant or provider text, and its kind as the
 * value-free step. Anything else is UNEXPECTED_RESPONSE with the utility's sentence. The destinations
 * Expedia offered for an ambiguous one are the failure's choices, as for the chain sources. */
function failure(error:unknown):HotelError {
 if(error instanceof HotelError)return error;
 const kind=failureKind(error),failed=new HotelError(codes[kind],`expedia-${kind}`);
 // Every kind but `unexpected` comes only from the shared component's four value-free error classes.
 if(kind!=='unexpected')failed.message=(error as Error).message;
 if(error instanceof ExpediaError&&error.kind==='ambiguous-destination'&&error.candidates?.length){
  failed.choices=[...error.candidates];failed.message+=' Offered choices: '+error.candidates.join(' | ')+'.';
 }
 return failed;
}

/** Test seams only; production passes none. `record` replaces the private record's start (`startRecord`). */
export interface ExpediaSeams {sessions?:Sessions;access?:AccessOptions['testing'];record?:typeof startRecord}

export function expediaReader(seams:ExpediaSeams={}):LayerReader {
 const none=async():Promise<never>=>{throw new HotelError('EXPEDIA_UNSUPPORTED');};
 return {
  async search({profile:given,query},context){
   // Dispatch names the one enrolled Expedia profile when none was given (`expediaProfile`).
   if(given===undefined)throw new HotelError('INVALID_COMPARISON');
   const profile=given;
   // `toRequest` is only for a query Expedia can take exactly: the read refuses any other by itself too.
   const refused=expediaRefusal('search',[query]);
   if(refused)throw refused;
   // The profile is the one the device owner set up for flights and hotels alike
   // (`browser-profiles/expedia/<profile>` with its marker): read, never created.
   if(!(seams.sessions??new Sessions()).exists('expedia',profile)){
    const absent=new HotelError('CREDENTIAL_SETUP_REQUIRED','expedia-profile');
    absent.message='This Expedia profile is not set up on this device. The device owner sets up the profile and its contact once; a search never creates them.';
    throw absent;
   }
   // The command's signal (Ctrl-C included) cancels the access transaction, whose rejection
   // arrives only after its Keychain helper and any open Google sign-in have ended.
   const {signal,dispose}=commandSignal(context.signal);
   // This search's private record (`packages/expedia/src/evidence.ts`): the access stages it passed
   // and whether the cards returned below agree with Expedia's response, compared in memory. It keeps
   // no value of either, never throws and changes nothing here; no result or output names it.
   const record=(seams.record??startRecord)({tool:'hotel',operation:'search',profile});
   // Access stages are sign-in points; the one search request is the search stage (as for flights).
   let requestOpen=false;
   const traceStage=(stage:string)=>{
    if(stage==='content-dispatched'){requestOpen=true;hotelTrace({stage:'search',step:'expedia-request',phase:'start'});}
    else if(stage==='content-returned'){requestOpen=false;hotelTrace({stage:'search',step:'expedia-request',phase:'end',outcome:'completed'});}
    else hotelTrace({stage:'sign-in',step:stage,phase:'point'});
   };
   try{
    const response=await searchStays(profile,toRequest(query),{signal,testing:seams.access,onStage:stage=>{record.stage(stage);traceStage(stage);},
     // The request's one readiness line: the mailbox's Google login expired and its sign-in is about to open.
     onMailboxSignIn:()=>(context.onHumanLogin??console.error)(mailboxSignInLine(profile))});
    hotelTrace({stage:'read',step:'parse',phase:'start'});
    let page:ReturnType<typeof toPage>;
    try{
     page=toPage(query,response);
     // Returned of Expedia's own reported total, when it reports one.
     const total=typeof response.total_available==='number'&&Number.isSafeInteger(response.total_available)&&response.total_available>=0?response.total_available:undefined;
     hotelTrace({stage:'read',step:'parse',phase:'end',outcome:'completed',coverage:{returned:response.results.length,...total!==undefined?{total}:{}},counts:{kept:page.hotels.length}});
    }
    catch(error){hotelTrace({stage:'read',step:'parse',phase:'end',outcome:'failed',error:'invalid-result'});throw error;}
    record.stays(response,page.hotels);
    return page;
   }catch(error){
    if(requestOpen)hotelTrace({stage:'search',step:'expedia-request',phase:'end',outcome:'failed',error:'request-failed'});
    throw failure(error);
   }
   finally{dispose();record.finish();}
  },
  open:none,rooms:none,points:none,
 };
}
export const expediaLayers=expediaReader();
