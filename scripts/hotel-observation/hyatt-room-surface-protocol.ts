import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import {validHyattPublicQuery,type HyattPublicQuery} from '../../packages/browser-extension/src/hotel/hyatt-public-query.js';
import {validHyattRoomSeedResult,type HyattRoomSeedResult} from '../../packages/browser-extension/src/hotel/hyatt-room-seed-protocol.js';

export const hyattRoomSurfaceQuery={destination:'Miami',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2} as const;
export const hyattRoomSurfaceUrl='https://www.hyatt.com/shop/rooms/miarm?checkinDate=2026-11-23&checkoutDate=2026-11-26&adults=2&rooms=1';
export interface HyattRoomSurfaceRequest {source:'hyatt';profile:string;query:HyattPublicQuery;nonce:string}
export type HyattRoomSurfaceOutcome='observed'|'context-changed'|'invalid-response'|'permission-required'|'browser-required'|'cancelled'|'timeout'|'network-error'|'cleanup-failed';
export type HyattRoomSurfaceStage='initialize'|'navigation'|'settle'|'native'|'cleanup'|'complete';
export interface HyattRoomSurfaceResult {
 kind:'hyatt-room-surface-v3';source:'hyatt';profile:string;outcome:HyattRoomSurfaceOutcome;stage:HyattRoomSurfaceStage;elapsedMs:number;
 propertyVerification:'unverified';queryVerification:'unverified';priceVerification:'unverified';childOccupancyVerification:'unverified';
 seed:HyattRoomSeedResult|null;cleanupComplete:boolean;
}
export function validHyattRoomSurfaceQuery(value:unknown):value is HyattPublicQuery {
 return validHyattPublicQuery(value)&&exactKeys(value,['destination','checkIn','checkOut','adults'])&&Object.entries(hyattRoomSurfaceQuery).every(([key,expected])=>value[key as keyof HyattPublicQuery]===expected);
}
export function validHyattRoomSurfaceRequest(value:unknown):value is HyattRoomSurfaceRequest {
 return exactKeys(value,['source','profile','query','nonce'])&&value.source==='hyatt'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&validHyattRoomSurfaceQuery(value.query)&&typeof value.nonce==='string'&&/^[a-f0-9]{32}$/.test(value.nonce);
}
export function validHyattRoomSurfaceResult(value:unknown,request:{source:'hyatt';profile:string}):value is HyattRoomSurfaceResult {
 if(!exactKeys(value,['kind','source','profile','outcome','stage','elapsedMs','propertyVerification','queryVerification','priceVerification','childOccupancyVerification','seed','cleanupComplete'])||value.kind!=='hyatt-room-surface-v3'||value.source!=='hyatt'||value.source!==request.source||value.profile!==request.profile||typeof value.profile!=='string'||!/^[a-z0-9_-]{1,32}$/.test(value.profile)||!['observed','context-changed','invalid-response','permission-required','browser-required','cancelled','timeout','network-error','cleanup-failed'].includes(String(value.outcome))||!['initialize','navigation','settle','native','cleanup','complete'].includes(String(value.stage))||!Number.isSafeInteger(value.elapsedMs)||Number(value.elapsedMs)<0||Number(value.elapsedMs)>70000||typeof value.cleanupComplete!=='boolean')return false;
 if(typeof value.outcome!=='string'||typeof value.stage!=='string'||['propertyVerification','queryVerification','priceVerification','childOccupancyVerification'].some(key=>value[key]!=='unverified'))return false;
 if(value.seed!==null&&(!validHyattRoomSeedResult(value.seed)||value.seed.native===null))return false;
 if(!value.cleanupComplete&&(value.outcome!=='cleanup-failed'||value.stage!=='cleanup')||value.outcome==='cleanup-failed'&&(value.cleanupComplete||value.stage!=='cleanup'))return false;
 // Evidence commits atomically after the one native read and final original pin.
 if(value.outcome==='observed'?!(value.cleanupComplete&&value.stage==='complete'&&value.seed!==null):value.stage==='complete'||value.seed!==null)return false;
 return new TextEncoder().encode(JSON.stringify(value)).byteLength<=96*1024;
}
