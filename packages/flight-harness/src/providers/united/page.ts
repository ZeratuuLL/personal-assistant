// One owned United tab driven through generic browser primitives
// (g0-contract.md). Every selector, sequence and decision is United's and lives in
// this directory; the extension only resolves the paths it is given, reports
// bounded facts and performs the guarded actions it is sent.
import {PrimitiveError,type PrimitiveClient,type PrimitiveGrant} from '../../../../browser-extension/src/primitives/client.js';
import type {Action,BatchStep,BatchStepResult,DigestSpec,Placement,PropName,ReadField,ReadRow,TextMode} from '../../../../browser-extension/src/primitives/wire.js';
import {tabPlacement} from '../../../../domain_api/tab-placement.js';

export type UnitedTabFailure='browser-required'|'cancelled'|'ready-timeout'|'injection-failed'|'network-error';
export class UnitedTabError extends Error {constructor(readonly reason:UnitedTabFailure){super(reason);}}
/** A node or document local code was working on is gone (re-rendered or navigated). */
export class UnitedStaleError extends Error {constructor(){super('stale');}}
export const unitedOrigin='https://www.united.com';
export const pause=(ms:number,signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
 if(signal.aborted){reject(new UnitedTabError('cancelled'));return;}
 const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},ms);
 const abort=()=>{clearTimeout(timer);reject(new UnitedTabError('cancelled'));};
 signal.addEventListener('abort',abort,{once:true});
});
/** A primitive failure as the closed failure of a United step. */
export function tabFailure(error:unknown):UnitedTabError|UnitedStaleError {
 if(error instanceof UnitedTabError||error instanceof UnitedStaleError)return error;
 if(error instanceof PrimitiveError&&(error.code==='stale-handle'||error.code==='document-changed'))return new UnitedStaleError();
 if(error instanceof PrimitiveError)return new UnitedTabError(error.connectionLost?'browser-required':error.code==='cancelled'?'cancelled':error.code==='network-error'?'network-error':'injection-failed');
 return new UnitedTabError('injection-failed');
}

/** One bounded query in a batch: a path below the document or a node handle. */
export interface Query {root?:string;css:string;fields:ReadField[];attributes?:string[];props?:PropName[];text?:TextMode;limit?:number}
export interface QueryResult {count:number;rows:ReadRow[]}
const maxQueries=16; // one register per query, two steps each

export class UnitedTab {
 private document:string|undefined;private href:string|null=null;private closed=false;
 private constructor(readonly grant:Pick<PrimitiveGrant,'call'|'close'>,readonly tab:string,private readonly signal:AbortSignal,private readonly attached=false){}
 /** A view of a document someone else bound and owns (the shared account flow): reads and
  * acts on that document only; it never rebinds, navigates or closes the tab or grant. */
 static attach(page:{grant:Pick<PrimitiveGrant,'call'>;tab:string;document:string},signal:AbortSignal=new AbortController().signal):UnitedTab{
  const call=((...args:Parameters<PrimitiveGrant['call']>)=>page.grant.call(...args)) as PrimitiveGrant['call'];
  const view=new UnitedTab({call,close:async()=>({cleanup:'confirmed'})},page.tab,signal,true);
  view.document=page.document;return view;
 }
 static async open(client:PrimitiveClient,url:string,signal:AbortSignal,placement:Placement=tabPlacement('united')):Promise<UnitedTab>{
  if(signal.aborted)throw new UnitedTabError('cancelled');
  let grant:PrimitiveGrant;
  try{grant=await client.open({classes:['tab','read','act','observe'],ttlMs:15*60_000});}catch(error){throw tabFailure(error);}
  try{const {tab}=await grant.call('tab.create',{url,placement},{stage:'search'});return new UnitedTab(grant,tab,signal);}
  catch(error){await grant.close().catch(()=>{});throw tabFailure(error);}
 }
 get documentId():string|undefined{return this.document;}
 get aborted():boolean{return this.signal.aborted;}
 /** Waits until the tab shows a loaded United document and binds it. A new address
  * binds the new document; node handles of the old one die with it. */
 async ready(timeoutMs=20000):Promise<string>{
  const end=Date.now()+timeoutMs;
  for(;;){
   if(this.signal.aborted)throw new UnitedTabError('cancelled');
   let state;try{state=await this.grant.call('tab.state',{tab:this.tab});}catch(error){throw tabFailure(error);}
   if(state.status==='complete'&&!state.pending&&state.page==='policy'){
    if(!this.document||state.href!==this.href){
     try{const bound=await this.grant.call('document.bind',{tab:this.tab});if(bound.origin!==unitedOrigin)throw new UnitedTabError('injection-failed');this.document=bound.document;this.href=state.href;}
     catch(error){const failure=tabFailure(error);if(!(failure instanceof UnitedStaleError))throw failure;this.document=undefined;}
    }
    if(this.document)return this.document;
   }
   if(Date.now()>=end)throw new UnitedTabError('ready-timeout');
   await pause(150,this.signal);
  }
 }
 /** The current address, read from the tab (only ever a United address). */
 async location():Promise<URL|null>{
  try{const state=await this.grant.call('tab.state',{tab:this.tab});return state.href?new URL(state.href):null;}catch(error){throw tabFailure(error);}
 }
 async navigate(url:string):Promise<void>{
  try{await this.grant.call('tab.navigate',{tab:this.tab,url},{stage:'search'});}catch(error){throw tabFailure(error);}
  this.document=undefined;this.href=null;
 }
 private bound():string{if(!this.document)throw new UnitedTabError('injection-failed');return this.document;}
 async read(css:string,fields:ReadField[],options:{root?:string;attributes?:string[];props?:PropName[];limit?:number;maxText?:number;digest?:DigestSpec;text?:'content'|'rendered'}={}){
  try{return await this.grant.call('dom.read',{document:this.bound(),path:[{css}],fields,...options});}catch(error){throw tabFailure(error);}
 }
 /** Runs bounded queries in as few read-only batches as the limits allow. */
 async query(queries:readonly Query[]):Promise<QueryResult[]>{
  const out:QueryResult[]=[];
  for(let start=0;start<queries.length;start+=maxQueries)out.push(...await this.batch(queries.slice(start,start+maxQueries)));
  return out;
 }
 /** One read-only batch; a batch over the per-batch row bound is split in halves. */
 private async batch(chunk:readonly Query[]):Promise<QueryResult[]>{
  const steps:BatchStep[]=[];
  chunk.forEach((q,i)=>{
   steps.push({op:'find',path:[{css:q.css}],...(typeof q.root==='string'?{root:q.root}:{}),into:`r${i}`,...(q.limit?{limit:q.limit}:{})},
    {op:'read',reg:`r${i}`,fields:q.fields,...(q.attributes?{attributes:q.attributes}:{}),...(q.props?{props:q.props}:{}),...(q.text?{text:q.text}:{})});
  });
  let result;
  try{result=await this.grant.call('dom.batch',{document:this.bound(),steps});}
  catch(error){
   if(error instanceof PrimitiveError&&error.code==='limit'&&chunk.length>1){
    const half=Math.ceil(chunk.length/2);
    return [...await this.batch(chunk.slice(0,half)),...await this.batch(chunk.slice(half))];
   }
   throw tabFailure(error);
  }
  if(result.stoppedAt!==null)throw new UnitedStaleError();
  return chunk.map((_,i)=>{
   const found=result.results[i*2] as Extract<BatchStepResult,{op:'find'}>|undefined,read=result.results[i*2+1] as Extract<BatchStepResult,{op:'read'}>|undefined;
   if(found?.op!=='find'||read?.op!=='read')throw new UnitedTabError('injection-failed');
   return {count:found.count,rows:read.rows};
  });
 }
 /** One guarded effect: every step before the act checks what local code decided on,
  * in the same injection. Never retried; an uncertain outcome is the caller's failure. */
 async act(steps:BatchStep[],stage:'search'|'sign-in'='search'):Promise<{acted:boolean;label:string|null}>{
  try{const result=await this.grant.call('dom.batch',{document:this.bound(),steps},{stage});return {acted:result.effects>0&&result.stoppedAt===null,label:result.label};}
  catch(error){throw tabFailure(error);}
 }
 async click(node:string,stage:'search'|'sign-in'='search'):Promise<boolean>{
  const action:Action={kind:'click'};
  try{return (await this.grant.call('dom.act',{document:this.bound(),node,action},{stage})).performed;}catch(error){throw tabFailure(error);}
 }
 async close():Promise<void>{
  if(this.closed||this.attached)return;this.closed=true;
  try{await this.grant.call('tab.close',{tab:this.tab},{stage:'cleanup'});}catch{/* the grant's own cleanup closes it */}
  finally{await this.grant.close().catch(()=>{});}
 }
}

/** Every element a selector matches, past the per-read row bound: an oversized
 * match set is split by `:nth-child` residues, which partition any element set. */
export async function readEvery(tab:UnitedTab,css:string,fields:ReadField[],maxText=400,attributes?:string[]):Promise<ReadRow[]>{
 const read=(selector:string)=>tab.read(selector,fields,{maxText,...(attributes?{attributes}:{})});
 const first=await read(css);
 if(first.rows.length>=first.total)return first.rows;
 const parts=css.split(',');
 for(let modulus=Math.ceil(first.total/400)+1;modulus<=64;modulus*=2){
  const rows:ReadRow[]=[];let short=false;
  for(let r=0;r<modulus&&!short;r++){
   const residue=`:nth-child(${modulus}n+${r===0?modulus:r})`;
   const part=await read(parts.map(p=>p.trim()+residue).join(','));
   if(part.rows.length<part.total)short=true;else rows.push(...part.rows);
  }
  if(!short)return rows;
 }
 throw new UnitedTabError('injection-failed');
}
