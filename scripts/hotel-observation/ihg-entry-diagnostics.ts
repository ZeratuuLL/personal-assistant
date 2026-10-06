import {exactKeys} from '../../packages/browser-extension/src/protocol.js';

export const entryStages=['entry-open','tab-before','direct-url-check','document-injection','tab-after','document-validation','loading-failure-limit','document-limit','stability','pre-action-repin','entry-state'] as const;
export const entryReasons=['tab-read-failed','url-missing','url-invalid','origin-or-path-rejected','pending-url-rejected','status-missing','status-unrecognized','injection-rejected','rows-missing','rows-empty','rows-multiple','row-malformed','document-untrusted','document-id-missing','document-limit','loading-failure-limit','pin-pending','pin-changed','direct-parameter-mismatch','direct-duplicate-parameter','direct-url-extra-parameters','direct-url-unclassified','cancelled','deadline','unmapped'] as const;
export const entryStatuses=['loading','complete','missing','other'] as const;
export const entryRoutes=['blank','reservation','results','missing','malformed','other-origin','other-path'] as const;
export const entryInjections=['rejected','empty','multiple','malformed','ready','loading','untrusted','missing'] as const;
export const entryGuards=['pending','ready','loading','terminal'] as const;
export type EntryStage=typeof entryStages[number];
export type EntryReason=typeof entryReasons[number];
export type EntryStatus=typeof entryStatuses[number];
export interface EntryDiagnostic {stage:EntryStage;reason:EntryReason;tabStatus:EntryStatus|null;loadingFailures:number}
export interface EntrySample {elapsedMs:number;tabStatus:EntryStatus|null;route:typeof entryRoutes[number]|null;pending:boolean|null;injection:typeof entryInjections[number]|null;guard:typeof entryGuards[number]|null}
export interface EntryEvidence {entryDiagnostic:EntryDiagnostic|null;entrySamples:EntrySample[];entrySamplesTruncated:boolean}
const member=(value:unknown,values:readonly string[])=>typeof value==='string'&&values.includes(value);
export function validEntryEvidence(value:EntryEvidence):boolean {
 const d=value.entryDiagnostic;
 if(d!==null&&(!exactKeys(d,['stage','reason','tabStatus','loadingFailures'])||!member(d.stage,entryStages)||!member(d.reason,entryReasons)||d.tabStatus!==null&&!member(d.tabStatus,entryStatuses)||!Number.isInteger(d.loadingFailures)||d.loadingFailures<0||d.loadingFailures>10))return false;
 if(typeof value.entrySamplesTruncated!=='boolean'||!Array.isArray(value.entrySamples)||value.entrySamples.length>16||value.entrySamplesTruncated&&value.entrySamples.length!==16)return false;
 return value.entrySamples.every(s=>exactKeys(s,['elapsedMs','tabStatus','route','pending','injection','guard'])&&Number.isInteger(s.elapsedMs)&&s.elapsedMs>=0&&s.elapsedMs<=130000&&(s.tabStatus===null||member(s.tabStatus,entryStatuses))&&(s.route===null||member(s.route,entryRoutes))&&(s.pending===null||typeof s.pending==='boolean')&&(s.injection===null||member(s.injection,entryInjections))&&(s.guard===null||member(s.guard,entryGuards)));
}
export const entryStatus=(value:unknown):EntryStatus=>value===undefined?'missing':value==='loading'||value==='complete'?value:'other';
export function entryRoute(value:unknown):EntrySample['route'] {
 if(value===undefined)return 'missing';if(typeof value!=='string'||value.length>8192)return 'malformed';if(value==='about:blank')return 'blank';
 try{const u=new URL(value);if(u.username||u.password)return 'malformed';if(u.origin!=='https://www.ihg.com')return 'other-origin';return u.pathname==='/hotels/us/en/reservation'?'reservation':u.pathname==='/hotels/us/en/find-hotels/hotel-search'?'results':'other-path';}catch{return 'malformed';}
}
export function entryUrlReason(value:unknown):EntryReason {const route=entryRoute(value);return route==='missing'?'url-missing':route==='malformed'?'url-invalid':'origin-or-path-rejected';}
export function freezeEvidence<T>(value:T):T {if(value&&typeof value==='object'){for(const child of Object.values(value))freezeEvidence(child);Object.freeze(value);}return value;}
// Inputs to this collector are closed classes only. Late read completions become
// no-ops after seal, including when an outer deadline wins the race.
export function createEntryEvidence(started:number){
 let active=true,stage:EntryStage='entry-open',tabStatus:EntryStatus|null=null,loadingFailures=0,diagnostic:EntryDiagnostic|null=null,truncated=false;const samples:EntrySample[]=[];
 return {
  stage(value:EntryStage){if(active)stage=value;},
  loading(value:number){if(active)loadingFailures=Math.min(10,Math.max(0,value));},
  sample(fields:Partial<Omit<EntrySample,'elapsedMs'>>){if(!active)return;if(fields.tabStatus!==undefined)tabStatus=fields.tabStatus;if(samples.length===16){truncated=true;return;}samples.push({elapsedMs:Math.min(130000,Math.max(0,Date.now()-started)),tabStatus:null,route:null,pending:null,injection:null,guard:null,...fields});},
  terminal(reason:EntryReason){if(active&&!diagnostic)diagnostic={stage,reason,tabStatus,loadingFailures};},
  seal():EntryEvidence {active=false;return freezeEvidence({entryDiagnostic:diagnostic?{...diagnostic}:null,entrySamples:samples.map(s=>({...s})),entrySamplesTruncated:truncated});},
 };
}
export type EntryRecorder=ReturnType<typeof createEntryEvidence>;
