import {exactKeys} from '../protocol.js';
import {validProof,type AccountProof} from '../account-protocol.js';
import {hotelAccountStages,type HotelAccountStage} from './protocol.js';

export const observationAction='dev-observe-hilton-search-v1' as const;
export const observationKind='hilton-search-evidence-v1' as const;
export const observationLimit=24*1024;
export interface HiltonObservationStay {destination:string;checkIn:string;checkOut:string}
export interface HiltonObservationRequest {source:'hilton';profile:string;action:typeof observationAction;expected:AccountProof;stay:HiltonObservationStay}
export const observationOutcomes=['captured','capture-unavailable','interaction-unavailable','query-unverified','schema-unrecognized','oversized','signed-out','identity-mismatch','access-denied','challenge','site-changed','browser-required','permission-required','cancelled','timeout','network-error','cleanup-failed'] as const;
export type HiltonObservationOutcome=typeof observationOutcomes[number];
export const observationPhases=['initialization','home-navigation','initial-account','entry-navigation','entry-account','document-pinning','search-account','controls-capture','final-account','final-proof','cleanup','completed'] as const;
export type HiltonObservationPhase=typeof observationPhases[number];
export const observationControls=['destination-input','destination-options','destination-match','destination-selection','dates-open','check-in','check-out','flexible-dates','dates-done','dates-verify','submit-control'] as const;
export type HiltonObservationControl=typeof observationControls[number];
type Scalar=string|number|boolean|null;
export interface HiltonNativeSample {
 ctyhocn:string;currencyCode:string;statusCode?:Scalar;lengthOfStay:number;
 summary:{status?:{type:Scalar};lowest?:{
  rateAmount?:Scalar;amountAfterTax?:Scalar;ratePlanCode?:Scalar;cmaTotalPriceIndicator?:Scalar;feeTransparencyIndicator?:Scalar;rateChangeIndicator?:Scalar;
  ratePlan?:{ratePlanName?:Scalar;attributes?:Scalar[];specialRateType?:Scalar;confidentialRates?:Scalar};
 }|null};
}
export interface HiltonSearchEvidence {
 navigation:{destination:string;checkIn:string;checkOut:string;placeId:string;hotelLocationBinding:'unverified'};
 request:{operationName:'shopMultiPropAvail';arrivalDate:string;departureDate:string;numRooms:1;numAdults:1;numChildren:0;specialRatesEmpty:true;ctyhocns:string[];currencyCodes:string[]};
 response:{httpStatus:number;bodyFormat:'json';propertyCount:number;samplesTruncated:boolean;nativePayloadSamples:HiltonNativeSample[]};
 dom:{destinationText:string;dateText:string;bookingLinks:{label:string;ctyhocn:string;arrivalDate:string;departureDate:string;room1NumAdults:'1';flexibleDates:'true'|'false'}[]};
}
export interface HiltonObservationResult {kind:typeof observationKind;stay:HiltonObservationStay;proof:AccountProof;observedAt:number;outcome:HiltonObservationOutcome;phase:HiltonObservationPhase;stage?:HotelAccountStage;control?:HiltonObservationControl;evidence:HiltonSearchEvidence|null}
export interface HiltonObservationPageResult {outcome:HiltonObservationOutcome;control?:HiltonObservationControl;evidence:HiltonSearchEvidence|null}
export const jsonBytes=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value)).byteLength;
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const text=(value:unknown,max=160):value is string=>typeof value==='string'&&value.length>0&&value.length<=max&&!/[\x00-\x1f\x7f]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:access|refresh|session)[_-]?token\s*[:=]|eyJ[A-Za-z0-9_-]{16}/i.test(value);
const date=(value:unknown):value is string=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
const code=(value:unknown):value is string=>typeof value==='string'&&/^[A-Z0-9]{7}$/.test(value);
const currency=(value:unknown):value is string=>typeof value==='string'&&/^[A-Z]{3}$/.test(value);
const scalar=(value:unknown):value is Scalar=>value===null||typeof value==='boolean'||(typeof value==='number'&&Number.isFinite(value))||text(value);
export function validObservationStay(value:unknown):value is HiltonObservationStay {
 return exactKeys(value,['destination','checkIn','checkOut'])&&text(value.destination)&&value.destination.trim().length>0&&!/^[a-z][a-z0-9+.-]*:|:\/\//i.test(value.destination.trim())&&date(value.checkIn)&&date(value.checkOut)&&value.checkOut>value.checkIn;
}
export function validObservationRequest(value:unknown):value is HiltonObservationRequest {
 return exactKeys(value,['source','profile','action','expected','stay'])&&value.source==='hilton'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&value.action===observationAction&&validProof(value.expected)&&validObservationStay(value.stay)&&value.stay.checkIn>=new Date().toISOString().slice(0,10);
}
function validSample(value:unknown):value is HiltonNativeSample {
 if(!record(value)||Object.keys(value).some(key=>!['ctyhocn','currencyCode','statusCode','lengthOfStay','summary'].includes(key))||!code(value.ctyhocn)||!currency(value.currencyCode)||!Number.isInteger(value.lengthOfStay)||Number(value.lengthOfStay)<1||('statusCode' in value&&!scalar(value.statusCode))||!record(value.summary)||Object.keys(value.summary).some(key=>!['status','lowest'].includes(key)))return false;
 if('status' in value.summary&&(!exactKeys(value.summary.status,['type'])||!scalar(value.summary.status.type)))return false;
 if(!('status' in value.summary)&&!('lowest' in value.summary))return false;
 if('lowest' in value.summary&&value.summary.lowest!==null){
  const low=value.summary.lowest;if(!record(low))return false;
  if(Object.keys(low).some(key=>key!=='ratePlan'&&!['rateAmount','amountAfterTax','ratePlanCode','cmaTotalPriceIndicator','feeTransparencyIndicator','rateChangeIndicator'].includes(key)))return false;
  if(Object.entries(low).some(([key,val])=>key!=='ratePlan'&&!scalar(val)))return false;
  if(!Object.keys(low).some(key=>key!=='ratePlan'))return false;
  if('ratePlan' in low){
   const plan=low.ratePlan;if(!record(plan)||Object.keys(plan).some(key=>!['ratePlanName','attributes','specialRateType','confidentialRates'].includes(key)))return false;
   if(Object.entries(plan).some(([key,val])=>key==='attributes'?(!Array.isArray(val)||val.length>12||!val.every(scalar)):!scalar(val)))return false;
  }
 }
 return jsonBytes(value)<=3*1024;
}
export function validObservationEvidence(value:unknown):value is HiltonSearchEvidence {
 if(!exactKeys(value,['navigation','request','response','dom']))return false;
 const n=value.navigation,r=value.request,s=value.response,d=value.dom;
 if(!exactKeys(n,['destination','checkIn','checkOut','placeId','hotelLocationBinding'])||!text(n.destination)||!date(n.checkIn)||!date(n.checkOut)||!text(n.placeId,256)||n.hotelLocationBinding!=='unverified')return false;
 if(!exactKeys(r,['operationName','arrivalDate','departureDate','numRooms','numAdults','numChildren','specialRatesEmpty','ctyhocns','currencyCodes'])||r.operationName!=='shopMultiPropAvail'||r.arrivalDate!==n.checkIn||r.departureDate!==n.checkOut||r.numRooms!==1||r.numAdults!==1||r.numChildren!==0||r.specialRatesEmpty!==true||!Array.isArray(r.ctyhocns)||r.ctyhocns.length<1||r.ctyhocns.length>100||!r.ctyhocns.every(code)||new Set(r.ctyhocns).size!==r.ctyhocns.length||!Array.isArray(r.currencyCodes)||r.currencyCodes.length<1||r.currencyCodes.length>4||!r.currencyCodes.every(currency))return false;
 if(!exactKeys(s,['httpStatus','bodyFormat','propertyCount','samplesTruncated','nativePayloadSamples'])||s.httpStatus!==200||s.bodyFormat!=='json'||!Number.isInteger(s.propertyCount)||Number(s.propertyCount)<0||Number(s.propertyCount)>100||!Array.isArray(s.nativePayloadSamples)||s.nativePayloadSamples.length!==Math.min(3,Number(s.propertyCount))||!s.nativePayloadSamples.every(validSample)||s.samplesTruncated!==(Number(s.propertyCount)>3))return false;
 const codes=r.ctyhocns as string[],currencies=r.currencyCodes as string[];
 if(new Set(currencies).size!==currencies.length)return false;
 const nights=(Date.parse(n.checkOut as string)-Date.parse(n.checkIn as string))/86400000;
 if(s.nativePayloadSamples.some(sample=>!codes.includes(sample.ctyhocn)||!currencies.includes(sample.currencyCode)||sample.lengthOfStay!==nights)||new Set(s.nativePayloadSamples.map(sample=>sample.ctyhocn)).size!==s.nativePayloadSamples.length)return false;
 if(!exactKeys(d,['destinationText','dateText','bookingLinks'])||d.destinationText!==n.destination||!text(d.dateText,256)||!Array.isArray(d.bookingLinks)||d.bookingLinks.length>3)return false;
 const longDate=(date:string)=>new Intl.DateTimeFormat('en-US',{timeZone:'UTC',year:'numeric',month:'long',day:'numeric'}).format(new Date(date+'T00:00:00Z'));
 if(d.dateText!==`Check-in ${longDate(n.checkIn as string)},  Check-out ${longDate(n.checkOut as string)}`)return false;
 if(d.bookingLinks.some(link=>!exactKeys(link,['label','ctyhocn','arrivalDate','departureDate','room1NumAdults','flexibleDates'])||!text(link.label)||!code(link.ctyhocn)||!codes.includes(String(link.ctyhocn))||link.arrivalDate!==n.checkIn||link.departureDate!==n.checkOut||link.room1NumAdults!=='1'||!['true','false'].includes(String(link.flexibleDates))))return false;
 return true;
}
export function validObservationPageResult(value:unknown):value is HiltonObservationPageResult {
 if(!record(value)||!exactKeys(value,['outcome','evidence',...(Object.hasOwn(value,'control')?['control']:[])]))return false;
 if(Object.hasOwn(value,'control')&&(value.outcome!=='interaction-unavailable'||!observationControls.includes(value.control as HiltonObservationControl)))return false;
 return observationOutcomes.includes(value.outcome as HiltonObservationOutcome)&&
  (value.outcome==='captured'?validObservationEvidence(value.evidence):value.evidence===null)&&jsonBytes(value)<=observationLimit;
}
export function validObservationResult(value:unknown):value is HiltonObservationResult {
 if(!record(value)||!exactKeys(value,['kind','stay','proof','observedAt','outcome','phase','evidence',...(Object.hasOwn(value,'stage')?['stage']:[]),...(Object.hasOwn(value,'control')?['control']:[])])||value.kind!==observationKind||!validObservationStay(value.stay)||!validProof(value.proof)||!Number.isSafeInteger(value.observedAt)||Number(value.observedAt)<=0||!observationPhases.includes(value.phase as HiltonObservationPhase))return false;
 if(Object.hasOwn(value,'stage')&&!hotelAccountStages.includes(value.stage as HotelAccountStage))return false;
 if(Object.hasOwn(value,'control')&&(!observationControls.includes(value.control as HiltonObservationControl)||Object.hasOwn(value,'stage')||!(value.outcome==='interaction-unavailable'&&value.phase==='controls-capture'||value.outcome==='cleanup-failed'&&value.phase==='cleanup')))return false;
 if(value.outcome==='captured'?(value.phase!=='completed'||Object.hasOwn(value,'stage')):value.phase==='completed')return false;
 if((value.outcome==='cleanup-failed')!==(value.phase==='cleanup'))return false;
 return validObservationPageResult({outcome:value.outcome,evidence:value.evidence})&&jsonBytes(value)<=observationLimit;
}
export function observationMatchesRequest(result:unknown,request:HiltonObservationRequest):result is HiltonObservationResult {
 if(!validObservationRequest(request)||!validObservationResult(result)||result.proof.salt!==request.expected.salt||result.proof.identityDigest!==request.expected.identityDigest||Object.keys(request.stay).some(key=>result.stay[key as keyof HiltonObservationStay]!==request.stay[key as keyof HiltonObservationStay]))return false;
 const normalized=(value:string)=>value.replace(/\s+/g,' ').trim().toLowerCase();
 const destination=result.evidence?.navigation.destination;
 return !result.evidence||((normalized(destination!)===normalized(request.stay.destination)||normalized(destination!).startsWith(normalized(request.stay.destination)+', '))&&result.evidence.navigation.checkIn===request.stay.checkIn&&result.evidence.navigation.checkOut===request.stay.checkOut);
}
