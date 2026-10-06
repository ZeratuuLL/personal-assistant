import {exactKeys} from '../protocol.js';
import {validProof,type AccountProof} from '../account-protocol.js';
import {hotelAccountStages,type HotelAccountStage} from './protocol.js';

// Developer-only IHG recovery preparation (capability `hotel-ihg-prepare-version`).
// In one fresh owned inactive tab it verifies the bound account, then either
// classifies the site's own sign-out control and its menu (`inspect`) or clicks
// exactly one such control once (`sign-out`), first opening one semantically
// linked menu when the control is hidden there. It reports `signed-out` only after
// the existing account reader confirms it. No credential, selector, URL or script
// is accepted; no anchor is read, adopted, refreshed or closed.
// v3: `inspect` also returns a finite, value-free `topology` of eligible hidden
// sign-out controls; `expand` and `click` are unchanged.
// v4: an optional `structure` request flag (inspect only) adds one bounded
// structural observation of the site's header around the hidden control.
// v5: a structure inspection (`inspect` + `structure`) is a header diagnostic that
// does not require a proved site session: it records the account reader's last
// stage on the pinned document (null only when `authenticated`), stops on a
// different available SDK identity, and adds `exactControls` (structure v2).
// Plain `inspect` and `sign-out` still require the full account proof.
// v6: structure v3 adds finite sign-out diagnostics (`unsafeSources`, and per
// sign-out `exactControls` entry its classification, href category and scan
// visibility); every inspect, expand and click decision is unchanged.
// v7: the one eligibility change: IHG's hooked header sign-out anchor with the
// exact no-op `javascript:void(0)` / `javascript:;` href (observed live) is a
// control like a same-origin https one; all other checks and flows are unchanged.
// v8: the structure diagnostic records an unknown-identity answer
// (`site-changed`/`member-identity-invalid`) as its stage instead of stopping;
// plain inspect and sign-out are unchanged.
// v9: structure v4 adds `signinLabels` (the native header Sign In anchor's public
// wording, bounded); no decision or account reader changes.
// v10: structure v5 adds `renderClass` to each `signinLabels` entry (diagnostic only).
// v11: structure v6 removes every raw `wording` field from `signinLabels` (the live
// DOM text carried a hidden member name); only finite shapes and `renderClass`
// remain, and older structures carrying wording are refused.
export const ihgPrepareVersion=11;
export const ihgSignOutControls=['none','hidden-only','one','many','unsafe'] as const;
export type IhgSignOutControl=typeof ihgSignOutControls[number];
// A visible native expander linked to the hidden control by ARIA or <details>.
export const ihgSignOutMenus=['none','one','many','unsafe'] as const;
export type IhgSignOutMenu=typeof ihgSignOutMenus[number];
// Why the first hidden exact-name match is not visible.
export const ihgHiddenReasons=['inert','aria-hidden','hidden-attr','style','no-rects'] as const;
export type IhgHiddenReason=typeof ihgHiddenReasons[number];
// v3 inspect-only topology. Diagnostic evidence, never authority to click: it
// counts eligible hidden exact-name controls and, for at most two of them,
// reports their own hidden reason, the nearest hiding ancestor within six levels
// (cause, role class, header/nav membership) and the visible elements related to
// that container by aria-controls, aria-owns, a role=menu aria-labelledby, a
// closed <details> summary, or a sibling button (report only). No text, ID,
// class, HTML, URL, account name or raw attribute value is carried.
export const ihgTopologyCounts=['none','one','many'] as const;
export type IhgTopologyCount=typeof ihgTopologyCounts[number];
export const ihgHidingDepths=['1','2','3','4','5','6','beyond'] as const;
export const ihgHidingCauses=['display-none','visibility','closed-details','none-found'] as const;
export const ihgHidingRoles=['menu','list','dialog','navigation','none','other'] as const;
export const ihgToggleKinds=['button','summary','role-button','other'] as const;
export const ihgToggleExpanded=['true','false','absent','other'] as const;
export const ihgToggleHaspopup=['absent','menu','true','other'] as const;
export const ihgTopologyLimit=2;
export interface IhgHidingAncestor {depth:typeof ihgHidingDepths[number];cause:typeof ihgHidingCauses[number];role:typeof ihgHidingRoles[number];header:boolean;nav:boolean}
export interface IhgToggleRelations {ariaControls:IhgTopologyCount;ariaOwns:IhgTopologyCount;menuLabelledby:IhgTopologyCount;details:IhgTopologyCount;sibling:IhgTopologyCount}
export interface IhgToggleCandidate {kind:typeof ihgToggleKinds[number];expanded:typeof ihgToggleExpanded[number];haspopup:typeof ihgToggleHaspopup[number];safeExpander:boolean}
export interface IhgHiddenTarget {reason:IhgHiddenReason;ancestor:IhgHidingAncestor;relations:IhgToggleRelations;candidate:IhgToggleCandidate|null}
export interface IhgSignOutTopology {eligibleHidden:IhgTopologyCount;truncated:boolean;targets:IhgHiddenTarget[]}
const relationKeys=['ariaControls','ariaOwns','menuLabelledby','details','sibling'] as const;
function validHiddenTarget(value:unknown):value is IhgHiddenTarget {
 if(!exactKeys(value,['reason','ancestor','relations','candidate'])||!ihgHiddenReasons.includes(value.reason as IhgHiddenReason))return false;
 const {ancestor,relations,candidate}=value;
 if(!exactKeys(ancestor,['depth','cause','role','header','nav'])||!ihgHidingDepths.includes(ancestor.depth as never)||!ihgHidingCauses.includes(ancestor.cause as never)||!ihgHidingRoles.includes(ancestor.role as never)||typeof ancestor.header!=='boolean'||typeof ancestor.nav!=='boolean')return false;
 if(!exactKeys(relations,[...relationKeys])||!relationKeys.every(key=>ihgTopologyCounts.includes(relations[key] as IhgTopologyCount)))return false;
 const related=relationKeys.some(key=>relations[key]!=='none');
 if(candidate!==null&&(!exactKeys(candidate,['kind','expanded','haspopup','safeExpander'])||!ihgToggleKinds.includes(candidate.kind as never)||!ihgToggleExpanded.includes(candidate.expanded as never)||!ihgToggleHaspopup.includes(candidate.haspopup as never)||typeof candidate.safeExpander!=='boolean'||!related))return false;
 // Without a hiding ancestor there is no container to relate a toggle to.
 if(ancestor.cause==='none-found')return ancestor.depth==='beyond'&&ancestor.role==='none'&&!ancestor.header&&!ancestor.nav&&!related&&candidate===null;
 return ancestor.depth!=='beyond';
}
export function validIhgSignOutTopology(value:unknown):value is IhgSignOutTopology {
 if(!exactKeys(value,['eligibleHidden','truncated','targets'])||!ihgTopologyCounts.includes(value.eligibleHidden as IhgTopologyCount)||typeof value.truncated!=='boolean'||!Array.isArray(value.targets))return false;
 const expected=value.eligibleHidden==='none'?0:value.eligibleHidden==='one'?1:ihgTopologyLimit;
 return value.targets.length===expected&&value.targets.every(validHiddenTarget)&&new TextEncoder().encode(JSON.stringify(value)).byteLength<=4096;
}
// v4 developer-only structure (`--inspect --structure`): the real site hooks
// needed to choose a native menu activation path, without user data.
// - `chain`: the first eligible hidden control and its ancestors up to the
//   header/banner root (at most 13 nodes);
// - `controls`: up to 40 visible interactive elements in that header root, each
//   with the index of its nearest chain ancestor and a label from a fixed public
//   vocabulary only (`text`/`empty` otherwise);
// - `css`: up to 20 same-origin selectors with :hover/:focus-within/:focus/
//   :focus-visible whose selector WITHOUT those pseudo-classes matches a chain
//   node (`match:'base-only'`: the pseudo state itself is never claimed), with
//   the fixed visibility-related properties they set.
// IDs, classes and test IDs pass a token filter (no email, long number, UUID,
// hex nonce or numbered account-like token); omitted tokens are only counted.
// Never: text outside the vocabulary, href, values, outerHTML, storage, cookies.
export const ihgStructureLabels=['sign in','sign out','log in','log out','account','my account','account menu','menu','main menu','open menu','close menu','profile','rewards','close','text','empty'] as const;
export const ihgStructureExpanded=['true','false','absent','other'] as const;
export const ihgStructureHaspopup=['absent','true','false','menu','listbox','dialog','other'] as const;
export const ihgStructurePseudos=['hover','focus-within','focus','focus-visible'] as const;
export const ihgStructureProperties=['display','visibility','opacity','pointer-events','max-height','height','transform','clip','clip-path'] as const;
export const ihgStructureLimits={chain:13,controls:40,selectors:20,selector:160,classes:12,refs:4,exact:8,bytes:16384} as const;
// v2 `exactControls`: a deliberately page-wide locator of visible elements with
// the exact Sign In / sign-out names (and visible leaf sign-out text), so a reader
// conflict can be located; account v13 itself counts only hooked header anchors.
// The label is the matched rule, never page text; `landmark` is the nearest
// fixed container.
export const ihgStructureLandmarks=['dialog','header','nav','main','footer','aside','form','none'] as const;
// v3 (sign-out entries only; null on Sign In): the scan's own classification with
// the first failing check of the production rule, a finite href category for a
// sign-out anchor (never the value), and the scan's stricter visibility.
export const ihgStructureReasons=['name-broad','name-conflict','aria-labelledby','descendant-broad','form-associated','disabled','href-missing','href-invalid','href-scheme','href-origin','href-userinfo','target-other','download'] as const;
export type IhgStructureReason=typeof ihgStructureReasons[number];
export const ihgStructureClassifications=['not-control','not-matched','eligible',...ihgStructureReasons] as const;
export const ihgStructureHrefKinds=['absent','empty','hash','relative-same-origin','https-same-origin','https-other-origin','http','javascript-noop','javascript-other','other-scheme','invalid'] as const;
export const ihgStructureUnsafeSources=['none','control','plain-text','both'] as const;
// v4 `signinLabels` (at most 2): per visible header `a.login-signin`, the shape of
// its aria-label, text and title. v6: shape only (`text` = ordinary label wording,
// otherwise `other`); no wording value is ever returned.
export const ihgStructureLabelShapes=['absent','empty','whitespace','text','other'] as const;
export type IhgStructureLabelShape=typeof ihgStructureLabelShapes[number];
export interface IhgStructureLabelField {shape:IhgStructureLabelShape}
// v5 `renderClass`: the anchor's rendered (`innerText`) wording as a finite class;
// `repeated-sign-in` is exactly two "Sign in" runs. Diagnostic only.
export const ihgStructureRenderClasses=['empty','sign-in','repeated-sign-in','sign-out','other'] as const;
export type IhgStructureRenderClass=typeof ihgStructureRenderClasses[number];
export interface IhgStructureSigninLabel {ariaLabel:IhgStructureLabelField;text:IhgStructureLabelField;title:IhgStructureLabelField;renderClass:IhgStructureRenderClass}
// Exactly one key: a field still carrying `wording` (structure v4/v5) is refused.
const validLabelField=(value:unknown)=>exactKeys(value,['shape'])&&ihgStructureLabelShapes.includes(value.shape as never);
export interface IhgStructureExact {node:IhgStructureNode;label:'sign in'|'sign out';leaf:boolean;inHeaderRoot:boolean;landmark:typeof ihgStructureLandmarks[number];
 classification:typeof ihgStructureClassifications[number]|null;hrefKind:typeof ihgStructureHrefKinds[number]|null;pageVisible:boolean}
export interface IhgStructureNode {
 tag:string;role:string|null;id:string|null;classes:string[];testId:string|null;omitted:number;
 expanded:typeof ihgStructureExpanded[number];haspopup:typeof ihgStructureHaspopup[number];ariaHidden:typeof ihgStructureExpanded[number];
 controls:string[];owns:string[];labelledby:string[];hidden:boolean;inert:boolean;
 display:string;visibility:string;position:string;opacity:string;pointerEvents:string;index:number;
}
export interface IhgStructureControl {node:IhgStructureNode;label:typeof ihgStructureLabels[number];chainAncestor:number|null}
export interface IhgStructureSelector {selector:string;pseudo:typeof ihgStructurePseudos[number];chainIndex:number;match:'base-only';properties:(typeof ihgStructureProperties[number])[]}
export interface IhgSignOutStructure {
 version:6;unsafeSources:typeof ihgStructureUnsafeSources[number];signinLabels:IhgStructureSigninLabel[];signinTruncated:boolean;target:'found'|'none';header:'found'|'none';chain:IhgStructureNode[];chainTruncated:boolean;
 exactControls:IhgStructureExact[];exactTruncated:boolean;
 controls:IhgStructureControl[];controlsTruncated:boolean;
 css:{readable:number;unreadable:number;selectors:IhgStructureSelector[];truncated:boolean};truncated:boolean;
}
// A fixed site hook: identifier-like and none of the dynamic or personal shapes.
export const ihgStructureToken=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(value)&&!/\d{4,}|[0-9a-f]{8}-?[0-9a-f]{4}|(?:account|member|user|email|token|session|nonce|uid|guid)[-_]?[a-z]*\d/i.test(value)&&!(/[0-9a-f]{12,}/i.test(value)&&/\d/.test(value));
// Exclude attribute values, escapes and functional selectors; every emitted hook
// passes the same filter as a node ID/class. Omitted rules remain unverified.
export const ihgStructureSelectorSafe=(value:string):boolean=>/^[A-Za-z0-9_.# :>+~*-]+$/.test(value)&&value.split(/[.# :>+~*]+/).filter(Boolean).every(ihgStructureToken);
const cssKeyword=(value:unknown)=>typeof value==='string'&&/^[a-z-]{1,24}$/.test(value);
const nonNegative=(value:unknown,max:number)=>Number.isSafeInteger(value)&&Number(value)>=0&&Number(value)<=max;
function validStructureNode(value:unknown):value is IhgStructureNode {
 if(!exactKeys(value,['tag','role','id','classes','testId','omitted','expanded','haspopup','ariaHidden','controls','owns','labelledby','hidden','inert','display','visibility','position','opacity','pointerEvents','index']))return false;
 const tokens=(list:unknown,max:number)=>Array.isArray(list)&&list.length<=max&&list.every(ihgStructureToken)&&new Set(list).size===list.length;
 return typeof value.tag==='string'&&/^[a-z][a-z0-9-]{0,31}$/.test(value.tag)&&(value.role===null||typeof value.role==='string'&&/^[a-z-]{1,32}$/.test(value.role))&&(value.id===null||ihgStructureToken(value.id))&&
  tokens(value.classes,ihgStructureLimits.classes)&&(value.testId===null||ihgStructureToken(value.testId))&&nonNegative(value.omitted,1000)&&
  ihgStructureExpanded.includes(value.expanded as never)&&ihgStructureHaspopup.includes(value.haspopup as never)&&ihgStructureExpanded.includes(value.ariaHidden as never)&&
  [value.controls,value.owns,value.labelledby].every(list=>tokens(list,ihgStructureLimits.refs))&&typeof value.hidden==='boolean'&&typeof value.inert==='boolean'&&
  [value.display,value.visibility,value.position,value.pointerEvents].every(cssKeyword)&&typeof value.opacity==='string'&&/^(?:0|1|0?\.\d{1,3})$/.test(value.opacity)&&nonNegative(value.index,10000);
}
export function validIhgSignOutStructure(value:unknown):value is IhgSignOutStructure {
 if(!exactKeys(value,['version','unsafeSources','signinLabels','signinTruncated','target','header','chain','chainTruncated','controls','controlsTruncated','exactControls','exactTruncated','css','truncated'])||value.version!==6||!ihgStructureUnsafeSources.includes(value.unsafeSources as never)||
  !Array.isArray(value.signinLabels)||value.signinLabels.length>2||typeof value.signinTruncated!=='boolean'||!value.signinLabels.every(entry=>exactKeys(entry,['ariaLabel','text','title','renderClass'])&&validLabelField(entry.ariaLabel)&&validLabelField(entry.text)&&validLabelField(entry.title)&&ihgStructureRenderClasses.includes(entry.renderClass as never))||!['found','none'].includes(String(value.target))||!['found','none'].includes(String(value.header))||
  typeof value.chainTruncated!=='boolean'||typeof value.controlsTruncated!=='boolean'||typeof value.exactTruncated!=='boolean'||typeof value.truncated!=='boolean')return false;
 const {chain,controls,css,exactControls}=value;
 if(!Array.isArray(exactControls)||exactControls.length>ihgStructureLimits.exact||!exactControls.every(entry=>exactKeys(entry,['node','label','leaf','inHeaderRoot','landmark','classification','hrefKind','pageVisible'])&&validStructureNode(entry.node)&&
  (entry.label==='sign in'||entry.label==='sign out')&&typeof entry.leaf==='boolean'&&(!entry.leaf||entry.label==='sign out')&&typeof entry.inHeaderRoot==='boolean'&&(value.header==='found'||!entry.inHeaderRoot)&&ihgStructureLandmarks.includes(entry.landmark as never)&&
  typeof entry.pageVisible==='boolean'&&(entry.label==='sign in'?entry.classification===null&&entry.hrefKind===null:
   ihgStructureClassifications.includes(entry.classification as never)&&(entry.classification!=='not-control'||entry.leaf)&&
   // An href category exists exactly for a non-leaf sign-out anchor.
   (!entry.leaf&&(entry.node as IhgStructureNode).tag==='a'?ihgStructureHrefKinds.includes(entry.hrefKind as never):entry.hrefKind===null))))return false;
 if(!Array.isArray(chain)||chain.length>ihgStructureLimits.chain||!chain.every(validStructureNode)||(value.target==='none')!==(chain.length===0))return false;
 if(!Array.isArray(controls)||controls.length>ihgStructureLimits.controls||value.header==='none'&&controls.length>0||!controls.every(control=>exactKeys(control,['node','label','chainAncestor'])&&validStructureNode(control.node)&&ihgStructureLabels.includes(control.label as never)&&
  (control.chainAncestor===null||Number.isSafeInteger(control.chainAncestor)&&Number(control.chainAncestor)>=0&&Number(control.chainAncestor)<chain.length)))return false;
 if(!exactKeys(css,['readable','unreadable','selectors','truncated'])||!nonNegative(css.readable,10000)||!nonNegative(css.unreadable,10000)||typeof css.truncated!=='boolean'||!Array.isArray(css.selectors)||css.selectors.length>ihgStructureLimits.selectors)return false;
 if(!css.selectors.every(entry=>exactKeys(entry,['selector','pseudo','chainIndex','match','properties'])&&typeof entry.selector==='string'&&entry.selector.length>=1&&entry.selector.length<=ihgStructureLimits.selector&&ihgStructureSelectorSafe(entry.selector)&&
  ihgStructurePseudos.includes(entry.pseudo as never)&&Number.isSafeInteger(entry.chainIndex)&&Number(entry.chainIndex)>=0&&Number(entry.chainIndex)<chain.length&&entry.match==='base-only'&&Array.isArray(entry.properties)&&entry.properties.length<=ihgStructureProperties.length&&
  entry.properties.every(property=>ihgStructureProperties.includes(property as never))&&new Set(entry.properties).size===entry.properties.length))return false;
 return new TextEncoder().encode(JSON.stringify(value)).byteLength<=ihgStructureLimits.bytes;
}
// The sign-out control only (never the expander): `possible` from just before the
// final click injection until a valid reply proves either outcome.
export const ihgPrepareActions=['none','possible','clicked'] as const;
export type IhgPrepareAction=typeof ihgPrepareActions[number];
export const ihgPrepareStatuses=['inspected','signed-out','signed-out-before','identity-mismatch','control-unavailable','expanded-control-unavailable','sign-out-unconfirmed','challenge','access-denied','site-changed','network-error','permission-required','browser-required','cancelled','timeout','cleanup-failed'] as const;
export type IhgPrepareStatus=typeof ihgPrepareStatuses[number];
// `structure` (v4) is an optional developer flag, valid only with `inspect`.
export interface IhgPrepareRequest {source:'ihg';profile:string;action:'prepare-recovery-v1';expected:AccountProof;mode:'inspect'|'sign-out';structure?:true}
// `control`/`menu`/`hiddenReason` only describe a classified page; `stage` only a
// finite account stage behind a non-success status, or (v5) the account reader's
// last stage behind a structure `inspected` result, which proves no account.
// v3 `topology` is present exactly on an `inspected` result. v4 `structure` is a
// key only for a structure request: an object on `inspected`, otherwise null or
// absent (a worker-built failure need not know the flag).
export interface IhgPrepareResult {status:IhgPrepareStatus;control:IhgSignOutControl|null;menu:IhgSignOutMenu|null;hiddenReason:IhgHiddenReason|null;action:IhgPrepareAction;stage:HotelAccountStage|null;topology:IhgSignOutTopology|null;structure?:IhgSignOutStructure|null}

export function validIhgPrepareRequest(value:unknown):value is IhgPrepareRequest {
 const structure=!!value&&typeof value==='object'&&Object.hasOwn(value,'structure');
 return exactKeys(value,['source','profile','action','expected','mode',...(structure?['structure']:[])])&&value.source==='ihg'&&value.action==='prepare-recovery-v1'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&validProof(value.expected)&&(value.mode==='inspect'||value.mode==='sign-out')&&
  (!structure||value.structure===true&&value.mode==='inspect');
}
const classified=['inspected','control-unavailable','expanded-control-unavailable'];
// Statuses that prove the sign-out control was never clicked.
const unclicked=['inspected','signed-out-before','identity-mismatch','control-unavailable','expanded-control-unavailable'];
export function validIhgPrepareResult(value:unknown,request:IhgPrepareRequest):value is IhgPrepareResult {
 const hasStructure=!!value&&typeof value==='object'&&Object.hasOwn(value,'structure');
 if(!validIhgPrepareRequest(request)||!exactKeys(value,['status','control','menu','hiddenReason','action','stage','topology',...(hasStructure?['structure']:[])])||!ihgPrepareStatuses.includes(value.status as IhgPrepareStatus))return false;
 const status=String(value.status),{control,menu,hiddenReason,action,stage,topology}=value;
 if(status==='inspected'?!validIhgSignOutTopology(topology):topology!==null)return false;
 // v4: structure only for a structure request; required on `inspected`.
 if(request.structure!==true?hasStructure:status==='inspected'?!hasStructure||!validIhgSignOutStructure(value.structure):hasStructure&&value.structure!==null)return false;
 if(!ihgPrepareActions.includes(action as IhgPrepareAction))return false;
 if(classified.includes(status)){
  if(!ihgSignOutControls.includes(control as IhgSignOutControl)||!ihgSignOutMenus.includes(menu as IhgSignOutMenu))return false;
  if((control==='hidden-only')!==ihgHiddenReasons.includes(hiddenReason as IhgHiddenReason)||control!=='hidden-only'&&hiddenReason!==null)return false;
 }else if(control!==null||menu!==null||hiddenReason!==null)return false;
 // Inspect mode never acts; a click or expansion outcome needs sign-out mode.
 if(request.mode==='inspect'&&(action!=='none'||['signed-out','control-unavailable','expanded-control-unavailable','sign-out-unconfirmed'].includes(status)))return false;
 if(request.mode==='sign-out'&&status==='inspected')return false;
 if(control==='one'&&status!=='inspected')return false;
 if(status==='signed-out'&&action!=='clicked'||status==='sign-out-unconfirmed'&&action==='none'||unclicked.includes(status)&&action!=='none')return false;
 // v5: a structure `inspected` result may name the account reader's last stage
 // (no account claim); every other `inspected` result keeps a null stage.
 if(stage!==null&&(!hotelAccountStages.includes(stage as HotelAccountStage)||(request.structure===true?['signed-out','signed-out-before','identity-mismatch','control-unavailable','expanded-control-unavailable']:['inspected','signed-out','signed-out-before','identity-mismatch','control-unavailable','expanded-control-unavailable']).includes(status)))return false;
 return true;
}
export const emptyIhgPrepareResult=(status:IhgPrepareStatus,action:IhgPrepareAction='none',stage:HotelAccountStage|null=null):IhgPrepareResult=>({status,control:null,menu:null,hiddenReason:null,action,stage,topology:null});
