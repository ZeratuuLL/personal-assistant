import {exactKeys} from '../protocol.js';
import {hyattRecoveryFailures,hyattRecoveryPhases,hyattTraditionalLoginUrl,type HyattRecoveryFailure,type HyattRecoveryPhase} from './hyatt-recovery-protocol.js';

// v2 added the credential-free login-form probe; v3 replaced its shape with the
// shared matcher's finite strategy evidence; v4 makes shape `ready` structural
// (a disabled submit is allowed) with a bounded post-fill wait before the click.
// v5 adds the optional `account-structure` probe target. v6 reports the account
// inspection's finite reason stage instead of `identity-unavailable`. v7 reports
// the fixed `login-pin-*` reason a traditional-login pin attempt did not pin.
// v8 adds the account-structure readiness samples. v9 adds the developer-only
// `account-overview-structure` target. v10 adds that target's final component
// and resource summary. v11 returns ranked public Next.js static script paths.
// v12 shares the account v8 member-profile inspection. Older extensions fail.
// v13 shares the account v9 response-shape stages; v14 the account v10 untyped-response rule;
// v15 the account v11 MAIN-world member-profile reader. v16 adds the overview
// document's finite navigation metadata (resources version 3). v17 adds the
// developer-only `login-route` target. v18 adds that target's paired fixed-URL
// fetch summary (`fetches`). v19 shares the account v12 per-document
// member-profile request bounds and its `account-profile-http-429` stage.
export const hyattBootstrapVersion=19;
// Fixed overview route of the developer structure probe. Since account v8 it is
// also the production account route (`hyattAccountUrl`), but this probe never
// performs account proof, signed-out or login acceptance.
export const hyattAccountOverviewUrl='https://www.hyatt.com/profile/en-US/account-overview';
export interface HyattBootstrapScope {source:'hyatt';profile:string}
export interface HyattBootstrapRequest extends HyattBootstrapScope {
 action:'bootstrap';credential:{username:string;lastName:string;password:string};automaticTimeoutMs:number;
}
// Submission/session presence is never account proof. A separate attach command
// and the native worker's continuity/cleanup checks establish the first binding.
export type HyattBootstrapResult={status:'submitted'}|{status:'session-present'}|{status:HyattRecoveryFailure;phase?:HyattRecoveryPhase;stage?:string};
export function validHyattBootstrapRequest(value:unknown):value is HyattBootstrapRequest {
 if(!exactKeys(value,['source','profile','action','credential','automaticTimeoutMs'])||value.source!=='hyatt'||value.action!=='bootstrap'||typeof value.profile!=='string'||!/^[a-z0-9_-]{1,32}$/.test(value.profile)||!Number.isInteger(value.automaticTimeoutMs)||Number(value.automaticTimeoutMs)<1000||Number(value.automaticTimeoutMs)>80000)return false;
 const c=value.credential;
 return exactKeys(c,['username','lastName','password'])&&typeof c.username==='string'&&c.username.length>0&&c.username.length<=1024&&typeof c.lastName==='string'&&c.lastName.length>0&&c.lastName.length<=1024&&typeof c.password==='string'&&c.password.length>0&&c.password.length<=4096;
}
export function validHyattBootstrapResult(value:unknown):value is HyattBootstrapResult {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;const v=value as Record<string,unknown>;
 if(v.status==='submitted'||v.status==='session-present')return exactKeys(v,['status']);
 const phase=Object.hasOwn(v,'phase'),stage=Object.hasOwn(v,'stage');
 return exactKeys(v,['status',...(phase?['phase']:[]),...(stage?['stage']:[])])&&hyattRecoveryFailures.includes(v.status as HyattRecoveryFailure)&&(!phase||hyattRecoveryPhases.includes(v.phase as HyattRecoveryPhase))&&(!stage||phase&&typeof v.stage==='string'&&/^[a-z0-9-]{1,64}$/.test(v.stage));
}
export function hyattBootstrapResultMatches(value:unknown,scope:HyattBootstrapScope):value is HyattBootstrapResult {
 return scope.source==='hyatt'&&/^[a-z0-9_-]{1,32}$/.test(scope.profile)&&validHyattBootstrapResult(value);
}

// Credential-free probe of the traditional login form. The request has no
// credential field, and the result carries only fixed, value-free shape evidence.
// `target` is absent for the legacy login-form probe; `account-structure` reads
// only finite structure of canonical sign-in controls on the loyalty page;
// `account-overview-structure` reads the same structure plus finite identity-label
// evidence on the fixed account-overview route. `login-route` (v17) opens the
// fixed traditional-login URL directly, without the account read or signed-out
// preflight, and returns only the value-free form shape plus the existing
// resource summary of that document. A ready form proves route availability only:
// never signed-out state, session presence or authorization to log in.
export const hyattFormProbeTargets=['login-form','account-structure','account-overview-structure','login-route'] as const;
export type HyattFormProbeTarget=typeof hyattFormProbeTargets[number];
export interface HyattFormProbeRequest extends HyattBootstrapScope {action:'probe-form';automaticTimeoutMs:number;target?:HyattFormProbeTarget}
export const hyattShapeCounts=['none','one','many'] as const;
export type HyattShapeCount=typeof hyattShapeCounts[number];
export const hyattShapeNotices=['none','challenge','credential-rejected','access-denied'] as const;
// v3 per-field evidence from the shared matcher: finite counts and categories
// only. `matchedBy` reports the strategy that identified the single accepted
// control, or `conflict` when valid strategies identified different controls.
export const hyattFieldControls=['for','nested','aria','none'] as const;
export const hyattFieldTypes=['text','email','tel','password','other','none'] as const;
export const hyattFieldMatches=['label-exact','label-prefix','aria','conflict','none'] as const;
export interface HyattFieldEvidence {
 labelExact:HyattShapeCount;labelPrefix:HyattShapeCount;ariaExact:HyattShapeCount;autocomplete:HyattShapeCount;
 control:typeof hyattFieldControls[number];type:typeof hyattFieldTypes[number];matchedBy:typeof hyattFieldMatches[number];
}
export interface HyattSubmitEvidence {typeAttr:HyattShapeCount;effective:HyattShapeCount;textExact:HyattShapeCount;ariaExact:HyattShapeCount;matched:HyattShapeCount;disabled:boolean}
export interface HyattLoginFormShape {
 trusted:boolean;notice:typeof hyattShapeNotices[number];username:HyattFieldEvidence;lastName:HyattFieldEvidence;password:HyattFieldEvidence;
 passwordInputs:HyattShapeCount;submit:HyattSubmitEvidence;passwordInForm:boolean;sameForm:boolean;fieldsDisabled:boolean;ready:boolean;
}
// Probe output stages are an explicit enum: the seven production account/route
// stages plus the two fixed form stages. Anything else is dropped, never echoed.
// v6: the account inspection keeps the page's finite reason. These are its fixed
// stages (the account-page reason stages, plus a document with no reason and a
// ready page without exact identity labels). `identity-unavailable` remains for
// older extensions.
// v12 (account v8): the member-profile reader's fixed stages, and a first
// `profile: null` awaiting its confirming second read.
export const hyattAccountProfileStages=['account-profile-request-failed','account-profile-timeout','account-profile-http-4xx','account-profile-http-5xx','account-profile-http-other','account-profile-redirected','account-profile-not-json','account-profile-too-large','account-profile-shape-invalid','account-profile-identity-missing','account-profile-identity-invalid','account-profile-identity-conflict','account-profile-route-conflict',
 // v13 (account v9): fixed response-shape stages split from `account-profile-not-json`.
 'account-profile-mime-missing','account-profile-mime-html','account-profile-mime-other','account-profile-body-missing','account-profile-body-empty','account-profile-utf8-invalid','account-profile-json-invalid','account-profile-html-challenge','account-profile-html-denied',
 // v14 (account v10): untyped response with `profile:null`, never signed-out.
 'account-profile-mime-missing-null',
 // v19 (account v12): HTTP 429 split from `account-profile-http-4xx`.
 'account-profile-http-429'] as const;
export const hyattAccountInspectionStages=['account-pin-invalid','account-traversal-limit','account-controls-missing','account-signin-unanchored','account-state-conflict','account-banner-signin-ambiguous','account-banner-signin-disabled','account-menu-collapsed','account-menu-expanded','account-menu-ambiguous','account-menu-disabled','account-identity-label-ambiguous','account-identity-value-invalid','account-identity-read-failed','account-document-unrecognized','account-labels-missing',...hyattAccountProfileStages,'account-signed-out-unconfirmed','account-route-unrecognized'] as const;
// The fixed reasons a traditional-login pin attempt did not pin (`login-pin-*`).
export const hyattLoginPinStages=['login-pin-navigation-pending','login-pin-blank','login-pin-url-missing','login-pin-url-invalid','login-pin-origin-mismatch','login-pin-path-mismatch','login-pin-query-mismatch','login-pin-fragment-present','login-pin-route-noncanonical','login-pin-document-loading','login-pin-document-unavailable','login-pin-document-changed','login-pin-script-failed','login-pin-context-changed'] as const;
// v9: the fixed reason the overview tab committed somewhere other than the exact
// overview URL (`overview-route-*`). Diagnostics only: `login-path` names the
// traditional-login path and is never signed-out or login acceptance.
export const hyattOverviewRouteReasons=['url-invalid','origin-mismatch','login-path','path-mismatch','query-mismatch','fragment-present','route-noncanonical'] as const;
export type HyattOverviewRouteReason=typeof hyattOverviewRouteReasons[number];
export const hyattOverviewRouteStages=['overview-route-url-invalid','overview-route-origin-mismatch','overview-route-login-path','overview-route-path-mismatch','overview-route-query-mismatch','overview-route-fragment-present','overview-route-route-noncanonical'] as const;
// Classifies a rejected URL only; nothing about it is returned.
export function hyattOverviewRouteReason(raw:string):HyattOverviewRouteReason {
 let url:URL;try{url=new URL(raw);}catch{return 'url-invalid';}
 const canonical=new URL(hyattAccountOverviewUrl);
 if(url.origin!==canonical.origin||url.username||url.password)return 'origin-mismatch';
 if(url.pathname!==canonical.pathname)return url.pathname===new URL(hyattTraditionalLoginUrl).pathname?'login-path':'path-mismatch';
 return url.search!==canonical.search?'query-mismatch':url.hash?'fragment-present':'route-noncanonical';
}
export const hyattFormProbeStages=['document-changing','route-changed','login-form-unavailable','account-navigation','identity-invalid','identity-ambiguous','identity-unavailable','login-form-unpinned','login-form-unrecognized',...hyattAccountInspectionStages,...hyattLoginPinStages,...hyattOverviewRouteStages] as const;
export type HyattFormProbeStage=typeof hyattFormProbeStages[number];
export const hyattFormProbeStage=(value:unknown):HyattFormProbeStage|undefined=>hyattFormProbeStages.includes(value as HyattFormProbeStage)?value as HyattFormProbeStage:undefined;
// Finite structure of the loyalty page's canonical sign-in controls. Counts are
// of VISIBLE elements only (visibleSignIn, accountMenu, signedInControl); each
// signature still records hidden matches through `visible`. No text, attribute
// value, ID, URL, account value or digest is ever carried.
export const hyattStructureTags=['anchor','button','role-button','other'] as const;
// `account-overview` (target and sample route) is produced and accepted only for
// the account-overview-structure target; loyalty structure is unchanged.
export const hyattStructureTargets=['traditional-login','account-page','account-overview','same-origin-other','other-origin','absent','invalid'] as const;
export const hyattStructureHaspopup=['absent','menu','true','other'] as const;
export const hyattStructureExpanded=['absent','true','false','other'] as const;
export const hyattStructurePhrases=['sign-in','sign-in-or-join'] as const;
export const hyattStructureSignatureLimit=8;
export interface HyattStructureSignature {
 count:'one'|'many';phrase:typeof hyattStructurePhrases[number];tag:typeof hyattStructureTags[number];visible:boolean;
 header:boolean;banner:boolean;nav:boolean;footer:boolean;main:boolean;shadow:boolean;
 target:typeof hyattStructureTargets[number];yourAccountLabel:boolean;haspopup:typeof hyattStructureHaspopup[number];expanded:typeof hyattStructureExpanded[number];disabled:boolean;
}
// One finite readiness sample per pinned read (at most 6, about 2s apart).
export const hyattStructureBuckets=['none','1-9','10-99','100-999','1000+'] as const;
export const hyattStructureReadyStates=['loading','interactive','complete','other'] as const;
export const hyattStructureNotices=['none','access-denied','challenge','site-error'] as const;
export const hyattStructureSampleLimit=6;
export interface HyattStructureSample {
 readyState:typeof hyattStructureReadyStates[number];elements:typeof hyattStructureBuckets[number];undefinedCustom:typeof hyattStructureBuckets[number];
 customWithoutOpenRoot:typeof hyattStructureBuckets[number];iframes:typeof hyattStructureBuckets[number];bodyText:'empty'|'short'|'long';
 route:'account-page'|'account-overview'|'other';notice:typeof hyattStructureNotices[number];
 visibleSignIn:HyattShapeCount;accountMenu:HyattShapeCount;signedInControl:HyattShapeCount;bannerSignIn:HyattShapeCount;
}
export interface HyattAccountStructure {
 version:1;limit:'complete'|'traversal-limit';stable:boolean;
 visibleSignIn:HyattShapeCount;accountMenu:HyattShapeCount;signedInControl:HyattShapeCount;
 signatures:HyattStructureSignature[];truncated:boolean;samples:HyattStructureSample[];
}
// v9 overview evidence, one per structure sample. For each exact identity label
// ("Member ID", "World of Hyatt Number"): the count of visible innermost elements
// with exactly that text, their tag classes, open-shadow presence, and per pairing
// the count of visible paired value elements plus whether every paired value
// matches the account reader's identifier pattern. `labelControl` mirrors the
// account reader's own `label` lookup. Separate counts for an exact "My Account"
// heading, "My Account" control and "Sign Out" control. No text, attribute value,
// ID, name, URL, identity value or digest is carried.
export const hyattOverviewLabelTags=['label','dt','th','heading','span','div','p','strong','other'] as const;
export type HyattOverviewLabelTag=typeof hyattOverviewLabelTags[number];
export interface HyattOverviewPairing {count:HyattShapeCount;valid:boolean}
export interface HyattOverviewLabel {
 labels:HyattShapeCount;tags:HyattOverviewLabelTag[];shadow:boolean;
 labelControl:HyattOverviewPairing;dtDd:HyattOverviewPairing;ariaLabelledby:HyattOverviewPairing;adjacentSibling:HyattOverviewPairing;
}
export interface HyattAccountOverview {memberId:HyattOverviewLabel;worldOfHyattNumber:HyattOverviewLabel;myAccountHeading:HyattShapeCount;myAccountControl:HyattShapeCount;signOut:HyattShapeCount}
// v10 overview-only component/resource summary, read once after the timeline.
// Custom-element tag names (strict grammar) with count, undefined and open-root
// buckets; same-origin script asset paths (strict grammar, no query/fragment);
// cross-origin script hostnames; grouped fetch/XHR summaries whose path is only a
// fixed keyword class. No request is made and no body, header, text, ID or other
// attribute is read. `timeline` distinguishes an unavailable or empty resource
// timeline from observed requests; `possiblyTruncated` means at least 250 entries
// were buffered.
// v11 (resources version 2) also returns public Next.js static script paths (see
// `hyattNextScriptPath`), ranks script paths, raises the path cap to 32 and adds
// `nextRedacted`: `_next` script paths that fail both grammars (disjoint from
// `redacted`).
// v16 (resources version 3) adds `navigation`: finite metadata of the one
// navigation timing entry whose name is exactly the pinned overview URL. `state`
// is `unavailable` (API missing or threw), `absent` (no entry) or `mismatch` (not
// exactly one entry, wrong entry type or another name); every other field is then
// `unavailable`. Status is the integer `responseStatus` 100-599. Sizes are
// bucketed. `worker` is `workerStart > 0`. A browser reports zero redirects when
// any cross-origin redirect occurred, so `none` is not proof of no redirect. These
// are clues only: never authentication state, response provenance or proof of
// interception. No URL, header or body is read or returned.
export const hyattNavigationStates=['matched','absent','mismatch','unavailable'] as const;
export const hyattNavigationTypes=['navigate','reload','back-forward','prerender','other','unavailable'] as const;
export const hyattNavigationSizes=['zero','1-1023','1024-16383','16384-plus','unavailable'] as const;
export const hyattNavigationRedirects=['none','one','many','unavailable'] as const;
export interface HyattOverviewNavigation {
 state:typeof hyattNavigationStates[number];status:number|'unavailable';type:typeof hyattNavigationTypes[number];
 transfer:typeof hyattNavigationSizes[number];encoded:typeof hyattNavigationSizes[number];decoded:typeof hyattNavigationSizes[number];
 worker:boolean|'unavailable';redirects:typeof hyattNavigationRedirects[number];
}
export const hyattTagNamePattern=/^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/;
export const hyattScriptPathLimit=160;
const scriptDirectory=/^(?:[A-Za-z][A-Za-z_-]*|\d+(?:\.\d+){0,3})$/,scriptFile=/^[A-Za-z0-9._-]+\.m?js$/;
// Next.js public assets: exactly `/_next/static/` or `/profile/_next/static/`, then
// at most 6 directories and one `.js` file. Directories are plain names (build
// ID, `chunks`, `pages`, `app`, numeric folders), an encoded dynamic route segment
// with matching brackets (`%5Bname%5D`, `%5B...name%5D`, `%5B%5B...name%5D%5D`) or
// a route group `(name)`. A file may start with one such dynamic segment. No other
// percent encoding, dot segment, query or fragment is accepted.
export const hyattNextScriptPrefixes=['/_next/static/','/profile/_next/static/'] as const;
const nextDirectory=/^(?:[A-Za-z0-9_-]{1,64}|%5[Bb](?:\.\.\.)?[A-Za-z0-9_-]{1,32}%5[Dd]|%5[Bb]%5[Bb]\.\.\.[A-Za-z0-9_-]{1,32}%5[Dd]%5[Dd]|\([A-Za-z0-9_-]{1,32}\))$/;
const nextFile=/^(?:%5[Bb](?:\.\.\.)?[A-Za-z0-9_-]{1,32}%5[Dd]|%5[Bb]%5[Bb]\.\.\.[A-Za-z0-9_-]{1,32}%5[Dd]%5[Dd])?[A-Za-z0-9._-]{0,128}\.js$/;
export function hyattNextScriptPath(path:unknown):path is string {
 if(typeof path!=='string'||path.length>hyattScriptPathLimit)return false;
 const prefix=hyattNextScriptPrefixes.find(value=>path.startsWith(value));if(!prefix)return false;
 const segments=path.slice(prefix.length).split('/');
 return segments.length>=1&&segments.length<=7&&nextFile.test(segments[segments.length-1]!)&&segments.slice(0,-1).every(segment=>nextDirectory.test(segment));
}
// Same-origin script asset path grammar, shared by the page check and validator
// (the serialized page repeats it literally).
export function hyattSafeScriptPath(path:unknown):path is string {
 if(hyattNextScriptPath(path))return true;
 if(typeof path!=='string'||path.length>hyattScriptPathLimit||!path.startsWith('/'))return false;
 const segments=path.slice(1).split('/');
 return segments.length>=1&&segments.length<=12&&scriptFile.test(segments[segments.length-1]!)&&segments.slice(0,-1).every(segment=>scriptDirectory.test(segment));
}
export const hyattHostnamePattern=/^(?=.{1,100}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
export const hyattRequestInitiators=['fetch','xmlhttprequest'] as const;
export const hyattRequestScopes=['same-origin','hyatt-subdomain','other'] as const;
// The first keyword found, in this order, in the lowercased request path.
export const hyattRequestPathClasses=['account','profile','member','session','auth','other'] as const;
export const hyattDurationBuckets=['under-100','100-499','500-1999','2000-plus','unavailable'] as const;
export const hyattTimelineStates=['available','empty','unavailable'] as const;
export const hyattResourceLimits={tags:12,scripts:32,hosts:8,requests:24,bytes:6144} as const;
export interface HyattOverviewTag {name:string;count:typeof hyattStructureBuckets[number];undefined:typeof hyattStructureBuckets[number];openRoot:typeof hyattStructureBuckets[number]}
export interface HyattOverviewRequest {
 initiator:typeof hyattRequestInitiators[number];scope:typeof hyattRequestScopes[number];path:typeof hyattRequestPathClasses[number];
 status:number|'unavailable';duration:typeof hyattDurationBuckets[number];count:typeof hyattStructureBuckets[number];
}
export interface HyattOverviewResources {
 version:3;
 components:{tags:HyattOverviewTag[];invalidNames:typeof hyattStructureBuckets[number];truncated:boolean;limit:'complete'|'traversal-limit'};
 scripts:{paths:string[];hosts:string[];redacted:typeof hyattStructureBuckets[number];nextRedacted:typeof hyattStructureBuckets[number];truncated:boolean};
 timeline:typeof hyattTimelineStates[number];entries:typeof hyattStructureBuckets[number]|'unavailable';possiblyTruncated:boolean;
 requests:HyattOverviewRequest[];requestsTruncated:boolean;navigation:HyattOverviewNavigation;
}
// v18 paired fetch summary of the `login-route` document. Two same-origin GETs
// of the fixed traditional-login URL from the pinned ISOLATED document, cookie-
// free (`omit`) first, then credentialed (`include`), otherwise identical
// (`cache:'no-store'`, `redirect:'manual'`), each bounded to 5 s and 64 KiB. Only
// finite classes are returned: never a body, header value, cookie or URL. The
// credentialed request is skipped after an explicit 403, 429 or a denied,
// challenge or rate-limit notice on the first. A difference between the two is
// only an association with the credentialed request: it never proves cookie
// corruption, never justifies clearing cookies and never changes account proof.
export const hyattLoginFetchStatuses=['opaque-redirect','network-error','timeout'] as const;
export const hyattLoginFetchMimes=['html','json','none','other'] as const;
export const hyattLoginFetchBodies=['zero','1-1023','1024-16383','16384-plus','unavailable'] as const;
export const hyattLoginFetchNotices=['none','denied','challenge','rate-limited','not-html','unavailable'] as const;
export interface HyattLoginFetch {
 status:number|typeof hyattLoginFetchStatuses[number];mime:typeof hyattLoginFetchMimes[number];body:typeof hyattLoginFetchBodies[number];
 truncated:boolean;notice:typeof hyattLoginFetchNotices[number];
}
export interface HyattLoginFetchPair {version:1;omit:HyattLoginFetch;include:HyattLoginFetch|'skipped'}
// The first row's explicit refusals that stop the credentialed request.
export const hyattLoginFetchStops=(row:HyattLoginFetch)=>row.status===403||row.status===429||row.notice==='denied'||row.notice==='challenge'||row.notice==='rate-limited';
function validHyattLoginFetch(value:unknown):value is HyattLoginFetch {
 if(!exactKeys(value,['status','mime','body','truncated','notice']))return false;
 const status=value.status,numeric=typeof status==='number';
 if(!(numeric?Number.isInteger(status)&&Number(status)>=100&&Number(status)<=599:hyattLoginFetchStatuses.includes(status as never))||!hyattLoginFetchMimes.includes(value.mime as never)||!hyattLoginFetchBodies.includes(value.body as never)||typeof value.truncated!=='boolean'||!hyattLoginFetchNotices.includes(value.notice as never))return false;
 // A read stopped at the cap is the largest bucket; only HTML has a heading class;
 // a request that produced no response has no body.
 if(value.truncated&&value.body!=='16384-plus')return false;
 if(value.mime!=='html'&&!['not-html','unavailable'].includes(String(value.notice)))return false;
 if(value.mime==='html'&&value.notice==='not-html')return false;
 return numeric||value.body==='unavailable'&&value.notice==='unavailable'&&!value.truncated&&(value.mime==='none'||value.status==='opaque-redirect');
}
export function validHyattLoginFetchPair(value:unknown):value is HyattLoginFetchPair {
 if(!exactKeys(value,['version','omit','include'])||value.version!==1||!validHyattLoginFetch(value.omit))return false;
 return value.include==='skipped'?hyattLoginFetchStops(value.omit):!hyattLoginFetchStops(value.omit)&&validHyattLoginFetch(value.include);
}
export type HyattFormProbeResult={status:'session-present'}|{status:'form-ready'|'form-unrecognized';shape:HyattLoginFormShape}|{status:'account-structure';structure:HyattAccountStructure}|{status:'account-overview-structure';structure:HyattAccountStructure;overviews:HyattAccountOverview[];resources:HyattOverviewResources}|{status:'login-route';shape:HyattLoginFormShape;resources:HyattOverviewResources;fetches:HyattLoginFetchPair}|{status:HyattRecoveryFailure;phase?:HyattRecoveryPhase;stage?:HyattFormProbeStage};
export function validHyattFormProbeRequest(value:unknown):value is HyattFormProbeRequest {
 const target=!!value&&typeof value==='object'&&Object.hasOwn(value,'target');
 return exactKeys(value,['source','profile','action','automaticTimeoutMs',...(target?['target']:[])])&&value.source==='hyatt'&&value.action==='probe-form'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&Number.isInteger(value.automaticTimeoutMs)&&Number(value.automaticTimeoutMs)>=1000&&Number(value.automaticTimeoutMs)<=80000&&
  (!target||hyattFormProbeTargets.includes(value.target as never));
}
const signatureKeys=['count','phrase','tag','visible','header','banner','nav','footer','main','shadow','target','yourAccountLabel','haspopup','expanded','disabled'];
function validStructureSignature(value:unknown,overview:boolean):value is HyattStructureSignature {
 return exactKeys(value,signatureKeys)&&(value.count==='one'||value.count==='many')&&hyattStructurePhrases.includes(value.phrase as never)&&hyattStructureTags.includes(value.tag as never)&&
  [value.visible,value.header,value.banner,value.nav,value.footer,value.main,value.shadow,value.yourAccountLabel,value.disabled].every(flag=>typeof flag==='boolean')&&
  hyattStructureTargets.includes(value.target as never)&&(overview||value.target!=='account-overview')&&hyattStructureHaspopup.includes(value.haspopup as never)&&hyattStructureExpanded.includes(value.expanded as never);
}
const sampleKeys=['readyState','elements','undefinedCustom','customWithoutOpenRoot','iframes','bodyText','route','notice','visibleSignIn','accountMenu','signedInControl','bannerSignIn'];
function validStructureSample(value:unknown,overview:boolean):value is HyattStructureSample {
 return exactKeys(value,sampleKeys)&&hyattStructureReadyStates.includes(value.readyState as never)&&[value.elements,value.undefinedCustom,value.customWithoutOpenRoot,value.iframes].every(item=>hyattStructureBuckets.includes(item as never))&&
  ['empty','short','long'].includes(String(value.bodyText))&&(value.route==='account-page'||value.route==='other'||overview&&value.route==='account-overview')&&hyattStructureNotices.includes(value.notice as never)&&
  [value.visibleSignIn,value.accountMenu,value.signedInControl,value.bannerSignIn].every(count=>hyattShapeCounts.includes(count as never));
}
// `overview` admits the overview-only target/route values; loyalty structure
// results never carry them.
export function validHyattAccountStructure(value:unknown,overview=false):value is HyattAccountStructure {
 return exactKeys(value,['version','limit','stable','visibleSignIn','accountMenu','signedInControl','signatures','truncated','samples'])&&value.version===1&&(value.limit==='complete'||value.limit==='traversal-limit')&&typeof value.stable==='boolean'&&
  [value.visibleSignIn,value.accountMenu,value.signedInControl].every(count=>hyattShapeCounts.includes(count as never))&&typeof value.truncated==='boolean'&&
  Array.isArray(value.signatures)&&value.signatures.length<=hyattStructureSignatureLimit&&value.signatures.every(signature=>validStructureSignature(signature,overview))&&
  new Set(value.signatures.map(signature=>JSON.stringify(signature))).size===value.signatures.length&&
  Array.isArray(value.samples)&&value.samples.length>=1&&value.samples.length<=hyattStructureSampleLimit&&value.samples.every(sample=>validStructureSample(sample,overview))&&
  new TextEncoder().encode(JSON.stringify(value)).byteLength<=8192;
}
const isCount=(value:unknown)=>hyattShapeCounts.includes(value as never);
function validOverviewPairing(value:unknown):value is HyattOverviewPairing {
 return exactKeys(value,['count','valid'])&&isCount(value.count)&&typeof value.valid==='boolean'&&(!value.valid||value.count!=='none');
}
function validOverviewLabel(value:unknown):value is HyattOverviewLabel {
 if(!exactKeys(value,['labels','tags','shadow','labelControl','dtDd','ariaLabelledby','adjacentSibling'])||!isCount(value.labels)||typeof value.shadow!=='boolean'||!Array.isArray(value.tags))return false;
 const tags=value.tags as unknown[];
 // Tags are distinct and in enum order; no label element means no tags or shadow.
 if(!tags.every(tag=>hyattOverviewLabelTags.includes(tag as never))||tags.some((tag,index)=>index>0&&hyattOverviewLabelTags.indexOf(tag as never)<=hyattOverviewLabelTags.indexOf(tags[index-1] as never)))return false;
 if(value.labels==='none'&&(tags.length>0||value.shadow||[value.dtDd,value.ariaLabelledby,value.adjacentSibling].some(pairing=>(pairing as {count?:unknown})?.count!=='none')))return false;
 return [value.labelControl,value.dtDd,value.ariaLabelledby,value.adjacentSibling].every(validOverviewPairing);
}
const isBucket=(value:unknown)=>hyattStructureBuckets.includes(value as never);
const distinct=(values:unknown[])=>new Set(values.map(value=>JSON.stringify(value))).size===values.length;
function validOverviewTag(value:unknown):value is HyattOverviewTag {
 return exactKeys(value,['name','count','undefined','openRoot'])&&typeof value.name==='string'&&value.name.length<=48&&hyattTagNamePattern.test(value.name)&&
  value.count!=='none'&&[value.count,value.undefined,value.openRoot].every(isBucket);
}
function validOverviewRequest(value:unknown):value is HyattOverviewRequest {
 return exactKeys(value,['initiator','scope','path','status','duration','count'])&&hyattRequestInitiators.includes(value.initiator as never)&&hyattRequestScopes.includes(value.scope as never)&&
  hyattRequestPathClasses.includes(value.path as never)&&(value.status==='unavailable'||Number.isInteger(value.status)&&(value.status===0||Number(value.status)>=100&&Number(value.status)<=599))&&
  hyattDurationBuckets.includes(value.duration as never)&&isBucket(value.count)&&value.count!=='none';
}
function validOverviewNavigation(value:unknown):value is HyattOverviewNavigation {
 if(!exactKeys(value,['state','status','type','transfer','encoded','decoded','worker','redirects'])||!hyattNavigationStates.includes(value.state as never))return false;
 const sizes=[value.transfer,value.encoded,value.decoded];
 // Only a matched entry carries metadata.
 if(value.state!=='matched')return value.status==='unavailable'&&value.type==='unavailable'&&sizes.every(size=>size==='unavailable')&&value.worker==='unavailable'&&value.redirects==='unavailable';
 return (value.status==='unavailable'||Number.isInteger(value.status)&&Number(value.status)>=100&&Number(value.status)<=599)&&hyattNavigationTypes.includes(value.type as never)&&
  sizes.every(size=>hyattNavigationSizes.includes(size as never))&&(typeof value.worker==='boolean'||value.worker==='unavailable')&&hyattNavigationRedirects.includes(value.redirects as never);
}
export function validHyattOverviewResources(value:unknown):value is HyattOverviewResources {
 if(!exactKeys(value,['version','components','scripts','timeline','entries','possiblyTruncated','requests','requestsTruncated','navigation'])||value.version!==3||!validOverviewNavigation(value.navigation))return false;
 const {components,scripts,requests}=value;
 if(!exactKeys(components,['tags','invalidNames','truncated','limit'])||!Array.isArray(components.tags)||components.tags.length>hyattResourceLimits.tags||!components.tags.every(validOverviewTag)||
  new Set(components.tags.map(tag=>(tag as HyattOverviewTag).name)).size!==components.tags.length||!isBucket(components.invalidNames)||typeof components.truncated!=='boolean'||!['complete','traversal-limit'].includes(String(components.limit)))return false;
 if(!exactKeys(scripts,['paths','hosts','redacted','nextRedacted','truncated'])||!isBucket(scripts.nextRedacted)||!Array.isArray(scripts.paths)||scripts.paths.length>hyattResourceLimits.scripts||!scripts.paths.every(hyattSafeScriptPath)||!distinct(scripts.paths)||
  !Array.isArray(scripts.hosts)||scripts.hosts.length>hyattResourceLimits.hosts||!scripts.hosts.every(host=>typeof host==='string'&&hyattHostnamePattern.test(host)&&host!=='www.hyatt.com')||!distinct(scripts.hosts)||
  !isBucket(scripts.redacted)||typeof scripts.truncated!=='boolean')return false;
 // An unavailable or empty timeline carries no request summaries.
 if(!hyattTimelineStates.includes(value.timeline as never)||typeof value.possiblyTruncated!=='boolean'||typeof value.requestsTruncated!=='boolean'||!Array.isArray(requests)||requests.length>hyattResourceLimits.requests||
  !requests.every(validOverviewRequest)||!distinct(requests.map(request=>({...(request as object),count:undefined}))))return false;
 if(value.timeline==='unavailable'&&(value.entries!=='unavailable'||requests.length>0||value.possiblyTruncated))return false;
 if(value.timeline==='empty'&&(value.entries!=='none'||requests.length>0||value.possiblyTruncated))return false;
 if(value.timeline==='available'&&(!isBucket(value.entries)||value.entries==='none'))return false;
 return new TextEncoder().encode(JSON.stringify(value)).byteLength<=hyattResourceLimits.bytes;
}
export function validHyattAccountOverview(value:unknown):value is HyattAccountOverview {
 return exactKeys(value,['memberId','worldOfHyattNumber','myAccountHeading','myAccountControl','signOut'])&&validOverviewLabel(value.memberId)&&validOverviewLabel(value.worldOfHyattNumber)&&
  [value.myAccountHeading,value.myAccountControl,value.signOut].every(isCount);
}
function validFieldEvidence(value:unknown):value is HyattFieldEvidence {
 return exactKeys(value,['labelExact','labelPrefix','ariaExact','autocomplete','control','type','matchedBy'])&&[value.labelExact,value.labelPrefix,value.ariaExact,value.autocomplete].every(isCount)&&
  hyattFieldControls.includes(value.control as never)&&hyattFieldTypes.includes(value.type as never)&&hyattFieldMatches.includes(value.matchedBy as never);
}
export function validHyattLoginFormShape(value:unknown):value is HyattLoginFormShape {
 if(!exactKeys(value,['trusted','notice','username','lastName','password','passwordInputs','submit','passwordInForm','sameForm','fieldsDisabled','ready']))return false;
 const submit=value.submit;
 return typeof value.trusted==='boolean'&&hyattShapeNotices.includes(value.notice as never)&&[value.username,value.lastName,value.password].every(validFieldEvidence)&&isCount(value.passwordInputs)&&
  exactKeys(submit,['typeAttr','effective','textExact','ariaExact','matched','disabled'])&&[submit.typeAttr,submit.effective,submit.textExact,submit.ariaExact,submit.matched].every(isCount)&&typeof submit.disabled==='boolean'&&
  typeof value.passwordInForm==='boolean'&&typeof value.sameForm==='boolean'&&typeof value.fieldsDisabled==='boolean'&&typeof value.ready==='boolean';
}
// The only failure stages of the `login-route` target: it never reads the
// account page or leaves the fixed login route.
export const hyattLoginRouteStages=['document-changing','login-form-unpinned','login-form-unrecognized',...hyattLoginPinStages] as const;
// Each structure result is accepted only for its own target, and form results
// only for the legacy target. Failures are shared, except that `overview-route-*`
// stages belong to the overview target alone and `login-route` accepts only its
// own fixed stages.
export function hyattFormProbeResultMatches(value:unknown,scope:HyattBootstrapScope&{target?:HyattFormProbeTarget}):value is HyattFormProbeResult {
 if(scope.source!=='hyatt'||!/^[a-z0-9_-]{1,32}$/.test(scope.profile)||!value||typeof value!=='object'||Array.isArray(value))return false;
 const v=value as Record<string,unknown>,structure=scope.target==='account-structure',overview=scope.target==='account-overview-structure',route=scope.target==='login-route';
 if(v.status==='login-route')return route&&exactKeys(v,['status','shape','resources','fetches'])&&validHyattLoginFormShape(v.shape)&&validHyattOverviewResources(v.resources)&&validHyattLoginFetchPair(v.fetches)&&
  new TextEncoder().encode(JSON.stringify(v)).byteLength<=16384;
 if(route&&['account-structure','account-overview-structure','session-present','form-ready','form-unrecognized'].includes(String(v.status)))return false;
 if(v.status==='account-structure')return structure&&exactKeys(v,['status','structure'])&&validHyattAccountStructure(v.structure);
 if(v.status==='account-overview-structure')return overview&&exactKeys(v,['status','structure','overviews','resources'])&&validHyattAccountStructure(v.structure,true)&&
  Array.isArray(v.overviews)&&v.overviews.length===v.structure.samples.length&&v.overviews.every(validHyattAccountOverview)&&validHyattOverviewResources(v.resources)&&
  new TextEncoder().encode(JSON.stringify(v)).byteLength<=16384;
 if(v.status==='session-present')return !structure&&!overview&&exactKeys(v,['status']);
 if(v.status==='form-ready'||v.status==='form-unrecognized')return !structure&&!overview&&exactKeys(v,['status','shape'])&&validHyattLoginFormShape(v.shape);
 const phase=Object.hasOwn(v,'phase'),stage=Object.hasOwn(v,'stage');
 return exactKeys(v,['status',...(phase?['phase']:[]),...(stage?['stage']:[])])&&hyattRecoveryFailures.includes(v.status as HyattRecoveryFailure)&&(!phase||hyattRecoveryPhases.includes(v.phase as HyattRecoveryPhase))&&
  (!stage||phase&&hyattFormProbeStage(v.stage)!==undefined&&(overview||!hyattOverviewRouteStages.includes(v.stage as never))&&(!route||hyattLoginRouteStages.includes(v.stage as never)));
}
