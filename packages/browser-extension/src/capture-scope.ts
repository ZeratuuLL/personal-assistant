// Pure shared contract for conservative capture and account-bound cache coverage.
export type Comparison={op:'='|'>='|'<='|'>'|'<';value:number};
export type Window={start:number;end:number};
export type Tier='Saver'|'Main'|'First';
export type Interval=[number,number];
export interface CaptureInput {
 stops?:Comparison;product?:{op:Comparison['op'];value:Tier};maxDuration?:number;
 outboundDeparture?:Window;outboundArrival?:Window;returnDeparture?:Window;returnArrival?:Window;
}
export interface CaptureScope {
 outboundDeparture?:Interval[];outboundArrival?:Interval[];returnDeparture?:Interval[];returnArrival?:Interval[];
 stops?:[number,number|null];tiers?:Tier[];maxDuration?:number;
}
const windows=['outboundDeparture','outboundArrival','returnDeparture','returnArrival'] as const;
const fields=[...windows,'stops','tiers','maxDuration'] as const;
export const tiers:Tier[]=['Saver','Main','First'];
const integer=(v:unknown):v is number=>Number.isSafeInteger(v)&&Number(v)>=0;
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
export function compare(value:number,c:Comparison):boolean {
 switch(c.op){case '=':return value===c.value;case '>':return value>c.value;case '<':return value<c.value;case '>=':return value>=c.value;case '<=':return value<=c.value;}
}
export function inWindow(minute:number,window:Window):boolean{return window.start<=window.end?minute>=window.start&&minute<=window.end:minute>=window.start||minute<=window.end;}
function intervals(w:Window):Interval[]{
 if(!record(w)||!integer(w.start)||!integer(w.end)||w.start>1439||w.end>1439)throw Error('Invalid capture window');
 if(w.start===w.end+1)return [[0,1439]];
 return w.start<=w.end?[[w.start,w.end]]:[[0,w.end],[w.start,1439]];
}
function stopRange(c:Comparison):[number,number|null]{
 if(!record(c)||!integer(c.value)||!['=','>=','<=','>','<'].includes(c.op))throw Error('Invalid capture comparison');
 switch(c.op){case '=':return [c.value,c.value];case '>=':return [c.value,null];case '>':return c.value===Number.MAX_SAFE_INTEGER?[1,0]:[c.value+1,null];case '<=':return [0,c.value];case '<':return c.value===0?[1,0]:[0,c.value-1];}
}
export function captureScope(input:CaptureInput={}):CaptureScope|undefined {
 const scope:CaptureScope={};
 for(const key of windows)if(input[key]){const r=intervals(input[key]);if(r.length!==1||r[0]![0]!==0||r[0]![1]!==1439)scope[key]=r;}
 if(input.stops){const r=stopRange(input.stops);if(r[0]!==0||r[1]!==null)scope.stops=r;}
 if(input.product){if(!tiers.includes(input.product.value)||!['=','>=','<=','>','<'].includes(input.product.op))throw Error('Invalid capture tier');const allowed=tiers.filter(t=>compare(tiers.indexOf(t),{op:input.product!.op,value:tiers.indexOf(input.product!.value)}));if(allowed.length!==3)scope.tiers=allowed;}
 if(input.maxDuration!==undefined){if(!integer(input.maxDuration))throw Error('Invalid capture duration');scope.maxDuration=input.maxDuration;}
 return Object.keys(scope).length?scope:undefined;
}
export function validCaptureScope(v:unknown):v is CaptureScope {
 if(!record(v)||!Object.keys(v).length||Object.keys(v).some(k=>!fields.includes(k as typeof fields[number])))return false;
 for(const key of windows)if(Object.hasOwn(v,key)){
  const r=v[key];if(!Array.isArray(r)||r.length<1||r.length>2||!r.every((p,i)=>Array.isArray(p)&&p.length===2&&integer(p[0])&&integer(p[1])&&p[0]<=p[1]&&p[1]<=1439&&(i===0||r[i-1][1]+1<p[0])))return false;
  if(r.length===1&&r[0][0]===0&&r[0][1]===1439)return false;
 }
 if(Object.hasOwn(v,'stops')){const r=v.stops;if(!Array.isArray(r)||r.length!==2||!integer(r[0])||(r[1]!==null&&!integer(r[1]))||r[0]===0&&r[1]===null||r[1]!==null&&r[0]>r[1]&&(r[0]!==1||r[1]!==0))return false;}
 if(Object.hasOwn(v,'tiers')){const r=v.tiers;if(!Array.isArray(r)||r.length>2||!r.every((t,i)=>tiers.includes(t)&&(i===0||tiers.indexOf(r[i-1])<tiers.indexOf(t))))return false;}
 return !Object.hasOwn(v,'maxDuration')||integer(v.maxDuration);
}
export function serializeCaptureScope(scope:CaptureScope|undefined):string {
 if(scope===undefined)return '{}';if(!validCaptureScope(scope))throw Error('Invalid capture scope');
 return JSON.stringify(Object.fromEntries(fields.filter(k=>Object.hasOwn(scope,k)).map(k=>[k,scope[k]])));
}
const upper=(n:number|null)=>n===null?Number.MAX_SAFE_INTEGER:n;
export function scopeCovers(captured:unknown,required:unknown):boolean {
 if(captured!==undefined&&!validCaptureScope(captured)||required!==undefined&&!validCaptureScope(required))return false;
 if(captured===undefined)return true;const a=captured as CaptureScope,b=(required??{}) as CaptureScope;
 for(const key of windows){const have=a[key]??[[0,1439]],need=b[key]??[[0,1439]];if(!need.every(([lo,hi])=>have.some(([start,end])=>start<=lo&&end>=hi)))return false;}
 const [al,ah]=a.stops??[0,null],[bl,bh]=b.stops??[0,null];
 if(bl<=upper(bh)&&(al>bl||upper(ah)<upper(bh)))return false;
 if(!(b.tiers??tiers).every(t=>(a.tiers??tiers).includes(t)))return false;
 return (b.maxDuration??Number.MAX_SAFE_INTEGER)<=(a.maxDuration??Number.MAX_SAFE_INTEGER);
}
export function matchesCaptureLeg(scope:CaptureScope|undefined,phase:'outbound'|'return',row:{departureTime:string;arrivalTime:string;durationMinutes:number;stops:number}):boolean {
 if(!scope)return true;
 const minute=(text:string)=>Number(text.slice(0,2))*60+Number(text.slice(3));
 for(const [clock,ranges] of [[row.departureTime,scope[phase==='outbound'?'outboundDeparture':'returnDeparture']],[row.arrivalTime,scope[phase==='outbound'?'outboundArrival':'returnArrival']]] as const){if(ranges&&!ranges.some(([start,end])=>inWindow(minute(clock),{start,end})))return false;}
 return (!scope.stops||compare(row.stops,{op:'>=',value:scope.stops[0]})&&(scope.stops[1]===null||compare(row.stops,{op:'<=',value:scope.stops[1]})))&&(scope.maxDuration===undefined||row.durationMinutes<=scope.maxDuration);
}
export function matchesCaptureTier(scope:CaptureScope|undefined,tier:Tier):boolean{return scope?.tiers===undefined||scope.tiers.includes(tier);}

// Both staged accessors can constrain returns only after an outbound is selected.
// Clone canonical data so request preparation never changes the caller's filters.
export function effectiveCaptureScope(scope:CaptureScope|undefined,selected:boolean):CaptureScope|undefined {
 if(scope===undefined)return undefined;
 const result=JSON.parse(serializeCaptureScope(scope)) as CaptureScope;
 if(!selected){delete result.returnDeparture;delete result.returnArrival;}
 return Object.keys(result).length?result:undefined;
}
