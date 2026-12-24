// United's flight-stream responses through the generic network recorder: one
// observer per search phase on that phase's results document, read back in
// bounded chunks and projected locally (observer.ts). Diagnostic and candidate
// evidence only; a missed or refused observation is reported as not observed.
import {unitedBuildMatches,unitedFlightRules,unitedObservation,type RecordedResponse,type UnitedObservation} from './observer.js';
import type {UnitedTab} from './page.js';

const chunkChars=450_000;

export class UnitedFlightObserver {
 private constructor(private readonly tab:UnitedTab,private readonly phase:'outbound'|'return',private readonly observer:string|null){}
 /** No recorder: one-way searches never compare the flight stream. */
 static off(tab:UnitedTab,phase:'outbound'|'return'):UnitedFlightObserver{return new UnitedFlightObserver(tab,phase,null);}
 /** Arms the phase's recorder on the tab's current document. Never fails the search. */
 static async start(tab:UnitedTab,phase:'outbound'|'return'):Promise<UnitedFlightObserver>{
  try{
   const document=tab.documentId;if(!document)return new UnitedFlightObserver(tab,phase,null);
   const {observer}=await tab.grant.call('network.observe',{document,rule:unitedFlightRules[phase==='return'?1:0]!,maxRecords:3,ms:120_000});
   return new UnitedFlightObserver(tab,phase,observer);
  }catch{return new UnitedFlightObserver(tab,phase,null);}
 }
 /** `final`: the phase is over, so an unfinished response is incomplete. */
 async read(final:boolean):Promise<UnitedObservation|null>{
  if(!this.observer)return null;
  try{
   const listed=await this.tab.grant.call('network.read',{observer:this.observer});
   const recorded:RecordedResponse[]=[];
   for(const record of listed.records.slice(0,2)){
    let body='',complete=record.complete,offset=0;
    for(;;){
     const part=(await this.tab.grant.call('network.read',{observer:this.observer,record:record.record,offset,maxChars:chunkChars})).records[0];
     if(!part||part.record!==record.record)return null;
     body+=part.chunk??'';offset=body.length;complete=part.complete;
     if(!part.chunk||offset>=part.bodyChars)break;
    }
    recorded.push({status:record.status,mime:record.mime,method:record.method,path:record.path,body,complete,truncated:record.truncated});
   }
   const scripts=await this.tab.read('script[src]',['attributes'],{attributes:['src'],limit:500});
   const sources=scripts.rows.flatMap(r=>{try{return [new URL(r.attributes?.[0]?.value??'','https://www.united.com/').href];}catch{return [];}});
   const observation=unitedObservation([...recorded,...listed.records.slice(2).map(r=>({status:r.status,mime:r.mime,method:r.method,path:r.path,body:'',complete:r.complete,truncated:r.truncated}))],this.phase,unitedBuildMatches(sources),final);
   return observation;
  }catch{return null;}
 }
 async stop():Promise<void>{if(this.observer)await this.tab.grant.call('network.stop',{observer:this.observer}).catch(()=>{});}
}
