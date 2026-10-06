import {exactKeys} from '../protocol.js';
import {validProof,type AccountProof} from '../account-protocol.js';
import {hotelAccountStages,type HotelAccountStage} from './protocol.js';

// Developer-only IHG site-session activation (capability `hotel-ihg-activation-version`).
// A Gigya SDK session can exist while the IHG site still shows its own Sign In
// control. In one fresh owned inactive tab this verifies the bound SDK account on
// one pinned document whose header shows Sign In and no sign-out, clicks the
// site's own Sign In control once through the existing account-page reader, then
// only observes: a persistent password form, a challenge, or, on a freshly
// loaded home document, two same-document reads with the bound SDK identity, a
// visible native sign-out control and no Sign In. Anything else is `unverified`,
// which is investigation evidence, not a human-only blocker. No credential,
// selector, URL or script is accepted; nothing is filled, submitted or signed out.
// v2: header facts use the account reader's v13 rule (visible hooked header anchors only).
// v3: header Sign In also recognizes the account v14 rendered fallback.
export const ihgActivationVersion=3;
// The native Sign In control only: `possible` from just before its injection is
// dispatched until a valid reply proves either outcome.
export const ihgActivationActions=['none','possible','clicked'] as const;
export type IhgActivationAction=typeof ihgActivationActions[number];
export const ihgActivationStatuses=['site-session-confirmed','unverified','form-shown','challenge','not-sdk-authenticated','identity-mismatch','sign-out-visible-before','sign-in-unavailable','access-denied','site-changed','network-error','timeout','cancelled','cleanup-failed','permission-required','browser-required'] as const;
export type IhgActivationStatus=typeof ihgActivationStatuses[number];
export const ihgActivationVisibility=['visible','none'] as const;
// Fixed header facts from the existing exact-name rules (never text or selectors).
export interface IhgActivationHeader {signIn:typeof ihgActivationVisibility[number];signOut:typeof ihgActivationVisibility[number]}
export interface IhgActivationRequest {source:'ihg';profile:string;action:'activate-sign-in-v1';expected:AccountProof}
export interface IhgActivationResult {status:IhgActivationStatus;action:IhgActivationAction;stage:HotelAccountStage|null;header:IhgActivationHeader|null}

export function validIhgActivationRequest(value:unknown):value is IhgActivationRequest {
 return exactKeys(value,['source','profile','action','expected'])&&value.source==='ihg'&&value.action==='activate-sign-in-v1'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&validProof(value.expected);
}
const validHeader=(value:unknown):value is IhgActivationHeader=>exactKeys(value,['signIn','signOut'])&&ihgActivationVisibility.includes(value.signIn as never)&&ihgActivationVisibility.includes(value.signOut as never);
// Statuses decided before any dispatch, and statuses that need the dispatch.
const beforeClick=['not-sdk-authenticated','sign-out-visible-before','sign-in-unavailable','permission-required','browser-required'];
const afterClick=['site-session-confirmed','unverified','form-shown'];
// Statuses that carry header facts; only these may.
const withHeader=['site-session-confirmed','unverified','sign-out-visible-before','sign-in-unavailable'];
export function validIhgActivationResult(value:unknown,request:IhgActivationRequest):value is IhgActivationResult {
 if(!validIhgActivationRequest(request)||!exactKeys(value,['status','action','stage','header'])||!ihgActivationStatuses.includes(value.status as IhgActivationStatus)||!ihgActivationActions.includes(value.action as IhgActivationAction))return false;
 const status=String(value.status),{action,stage,header}=value;
 if(beforeClick.includes(status)&&action!=='none'||afterClick.includes(status)&&action==='none')return false;
 if(header!==null&&(!withHeader.includes(status)||!validHeader(header))||header===null&&['site-session-confirmed','sign-out-visible-before'].includes(status))return false;
 if(status==='site-session-confirmed'&&(header as IhgActivationHeader).signIn!=='none'||['site-session-confirmed','sign-out-visible-before'].includes(status)&&(header as IhgActivationHeader).signOut!=='visible')return false;
 if(status==='sign-in-unavailable'&&header!==null&&(header as IhgActivationHeader).signOut!=='none')return false;
 if(stage!==null&&(!hotelAccountStages.includes(stage as HotelAccountStage)||['site-session-confirmed','form-shown','sign-out-visible-before','identity-mismatch'].includes(status)))return false;
 return true;
}
export const emptyIhgActivationResult=(status:IhgActivationStatus,action:IhgActivationAction='none',stage:HotelAccountStage|null=null):IhgActivationResult=>({status,action,stage,header:null});
