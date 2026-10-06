import {exactKeys} from '../protocol.js';
import {validProof,type AccountProof} from '../account-protocol.js';
import {hotelAccountStages,type HotelAccountStage} from './protocol.js';

// Developer-only Hilton recovery preparation (capability
// `hotel-hilton-prepare-version`, independent of the global handshake). In one
// fresh owned inactive tab at the fixed Hilton account home it proves the bound
// account with the existing Hilton reader, then either classifies the site's own
// sign-out control (`inspect`) or clicks exactly one such control once
// (`sign-out`), first opening at most one menu that is semantically linked to
// that control by `aria-controls`. After an acknowledged click it waits for the
// site's own logout navigation to settle, never interrupting it, and only then
// opens the home page once; `signed-out` needs the existing reader's confirmed
// negative there. No credential, selector, URL or script is accepted, and the
// result carries no text, label, identifier or URL. The IHG preparation
// (ihg-prepare-*) is separate and unchanged.
export const hiltonPrepareVersion=1;
export const hiltonSignOutControls=['none','hidden-only','one','many','unsafe'] as const;
export type HiltonSignOutControl=typeof hiltonSignOutControls[number];
export const hiltonSignOutMenus=['none','one','many'] as const;
export type HiltonSignOutMenu=typeof hiltonSignOutMenus[number];
// The sign-out control only (never a menu opener): `possible` from just before
// the click injection until a valid reply proves either outcome.
export const hiltonPrepareActions=['none','possible','clicked'] as const;
export type HiltonPrepareAction=typeof hiltonPrepareActions[number];
export const hiltonPrepareStatuses=['inspected','signed-out','signed-out-before','identity-mismatch','control-unavailable','expanded-control-unavailable','sign-out-unconfirmed','challenge','access-denied','site-changed','network-error','permission-required','browser-required','cancelled','timeout','cleanup-failed'] as const;
export type HiltonPrepareStatus=typeof hiltonPrepareStatuses[number];
export interface HiltonPrepareRequest {source:'hilton';profile:string;action:'hilton-prepare-recovery-v1';expected:AccountProof;mode:'inspect'|'sign-out'}
// `control`/`menu` describe a classified page only; `stage` is a finite account
// stage behind a non-success status.
export interface HiltonPrepareResult {status:HiltonPrepareStatus;control:HiltonSignOutControl|null;menu:HiltonSignOutMenu|null;action:HiltonPrepareAction;stage:HotelAccountStage|null}

export function validHiltonPrepareRequest(value:unknown):value is HiltonPrepareRequest {
 return exactKeys(value,['source','profile','action','expected','mode'])&&value.source==='hilton'&&value.action==='hilton-prepare-recovery-v1'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&validProof(value.expected)&&(value.mode==='inspect'||value.mode==='sign-out');
}
const classified=['inspected','control-unavailable','expanded-control-unavailable'];
// Statuses that prove the sign-out control was never clicked.
const unclicked=['inspected','signed-out-before','identity-mismatch','control-unavailable','expanded-control-unavailable'];
export function validHiltonPrepareResult(value:unknown,request:HiltonPrepareRequest):value is HiltonPrepareResult {
 if(!validHiltonPrepareRequest(request)||!exactKeys(value,['status','control','menu','action','stage'])||!hiltonPrepareStatuses.includes(value.status as HiltonPrepareStatus)||!hiltonPrepareActions.includes(value.action as HiltonPrepareAction))return false;
 const status=String(value.status),{control,menu,action,stage}=value;
 if(classified.includes(status)){if(!hiltonSignOutControls.includes(control as HiltonSignOutControl)||!hiltonSignOutMenus.includes(menu as HiltonSignOutMenu))return false;}
 else if(control!==null||menu!==null)return false;
 // Inspect mode never acts; a click or expansion outcome needs sign-out mode.
 if(request.mode==='inspect'&&(action!=='none'||['signed-out','control-unavailable','expanded-control-unavailable','sign-out-unconfirmed'].includes(status)))return false;
 if(request.mode==='sign-out'&&status==='inspected')return false;
 // One visible control is clicked in sign-out mode, so it is never "unavailable".
 if(control==='one'&&status!=='inspected')return false;
 if(status==='signed-out'&&action!=='clicked'||status==='sign-out-unconfirmed'&&action==='none'||unclicked.includes(status)&&action!=='none')return false;
 if(stage!==null&&(!hotelAccountStages.includes(stage as HotelAccountStage)||[...classified,'signed-out','signed-out-before','identity-mismatch'].includes(status)))return false;
 return true;
}
export const emptyHiltonPrepareResult=(status:HiltonPrepareStatus,action:HiltonPrepareAction='none',stage:HotelAccountStage|null=null):HiltonPrepareResult=>({status,control:null,menu:null,action,stage});
