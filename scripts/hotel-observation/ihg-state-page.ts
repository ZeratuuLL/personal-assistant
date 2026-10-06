/** Diagnostic only: inspect bounded, embedded JSON for source-known public price shapes. */
export interface IhgStateSummary {state:'ready'|'loading'|'untrusted';candidates:number;parsed:number;oversize:number;malformed:number;truncated:boolean;offerShapes:number;infoShapes:number;roomShapes:number}
export function ihgEmbeddedState(href:string):IhgStateSummary {
 const out:IhgStateSummary={state:'untrusted',candidates:0,parsed:0,oversize:0,malformed:0,truncated:false,offerShapes:0,infoShapes:0,roomShapes:0};
 if(window!==window.top||location.origin!=='https://www.ihg.com'||location.href!==href||href.length>8192)return out;
 if(document.readyState==='loading'){out.state='loading';return out;}
 out.state='ready';
 // Application JSON is never exported. Count only known public pricing shapes.
 const nodes=[...document.querySelectorAll('script[type="application/json"]')];out.candidates=Math.min(nodes.length,16);out.truncated=nodes.length>16;
 for(const element of nodes.slice(0,16)){
  const text=element.textContent??'';
  if(text.length>2*1024*1024){out.oversize++;continue;}
  let value:unknown;try{value=JSON.parse(text);out.parsed++;}catch{out.malformed++;continue;}
  const pending:{value:unknown;depth:number}[]=[{value,depth:0}];let visited=0;
  while(pending.length){
   if(++visited>10000){out.truncated=true;break;}
   const item=pending.pop()!;if(!item.value||typeof item.value!=='object')continue;
   const record=item.value as Record<string,unknown>;
   if(!Array.isArray(record)){
    if(typeof record.startDate==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(record.startDate)&&typeof record.endDate==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(record.endDate)&&Array.isArray(record.hotels)){
     out.offerShapes++;if(record.hotels.some(h=>h&&typeof h==='object'&&Array.isArray((h as Record<string,unknown>).productDefinitions)))out.roomShapes++;
    }
    if(Array.isArray(record.hotelInfo)&&record.hotelInfo.some(h=>h&&typeof h==='object'&&typeof (h as Record<string,unknown>).hotelCode==='string'&&(h as Record<string,unknown>).profile))out.infoShapes++;
   }
   if(item.depth>=12){out.truncated=true;continue;}
   const values=Object.values(record);if(values.length>1000)out.truncated=true;
   for(const child of values.slice(0,1000))if(child&&typeof child==='object')pending.push({value:child,depth:item.depth+1});
  }
 }
 if(location.href!==href)return {...out,state:'untrusted'};return out;
}
export function validIhgStateSummary(v:unknown):v is IhgStateSummary {
 if(!v||typeof v!=='object'||Array.isArray(v))return false;
 const x=v as Record<string,unknown>;
 if(Object.keys(x).sort().join(',')!=='candidates,infoShapes,malformed,offerShapes,oversize,parsed,roomShapes,state,truncated'||typeof x.state!=='string'||!['ready','loading','untrusted'].includes(x.state)||typeof x.truncated!=='boolean')return false;
 return ['candidates','parsed','oversize','malformed','offerShapes','infoShapes','roomShapes'].every(k=>Number.isInteger(x[k])&&Number(x[k])>=0&&Number(x[k])<=160000);
}
