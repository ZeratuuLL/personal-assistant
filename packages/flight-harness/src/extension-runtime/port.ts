import type {FlightOperation} from '../../../flight-transport/src/client.js';
import type {PageArgs,PageOperationId,PageResult} from '../../../flight-transport/src/page-operations.js';
import type {Id,IdentityOutcome,RequestParams,RequestResults,StepKind} from '../../../flight-transport/src/wire.js';

// The local flight workflows reach the browser only through this port: the
// steps of one flight-transport operation. Every call carries plain data: a
// fixed request kind, a page operation name with validated arguments, an
// approved destination, or a tab or document handle the operation owns.
//
// Account identity is sealed. An identity page operation returns an opaque
// handle in place of the provider's account identifier. The workflow learns only
// whether that handle matches the saved proofs it supplies (`identity.classify`)
// and, when the browser's own record allows it, a new proof (`identity.bind`).

export type ProofOutcome=IdentityOutcome;
export type PortKind=Exclude<StepKind,'page.run'>;
export type PortParams=Pick<RequestParams,PortKind>;
export type PortResults=Pick<RequestResults,PortKind>;
// Resolved per operation, so a workflow may assemble its arguments as a list.
export type PortPageArgs<I extends PageOperationId>=I extends PageOperationId?PageArgs<I>:never;
export type PortPageResult<I extends PageOperationId>=PageResult<I>;
// Observers a new document receives before any other page operation, as (source,'install').
export type PageInitializer='airline-identity'|'delta-search-observer'|'united-flight-observer'|'alaska-search-observer';

export interface FlightPort {
 // Rejects with FlightTransportError.
 request<K extends PortKind>(kind:K,params:PortParams[K],timeoutMs:number):Promise<PortResults[K]>;
 run<I extends PageOperationId>(document:Id,page:I,args:PortPageArgs<I>,timeoutMs:number):Promise<PortPageResult<I>>;
 // Address or load changes of a tab the operation presented to the person.
 onTabChanged(listener:(tab:Id)=>void):void;
}

/** Local account admission fence. Cleanup remains available after replacement
 * or cancellation; no credentials or new browser action may cross that fence. */
export function guardedAccountPort(raw:FlightPort,guard:()=>void):FlightPort {
 return {
  request:(kind,params,timeoutMs)=>{if(kind!=='tab.close')guard();return raw.request(kind,params,timeoutMs);},
  run:(document,page,args,timeoutMs)=>{guard();return raw.run(document,page,args,timeoutMs);},
  onTabChanged:listener=>raw.onTabChanged(listener),
 };
}

// The workflows' port over one live transport operation.
export function operationPort(operation:FlightOperation):FlightPort {
 return {
  request:<K extends PortKind>(kind:K,params:RequestParams[K],timeoutMs:number)=>operation.request(kind,params,timeoutMs),
  run:(document,page,args,timeoutMs)=>operation.run(document,page,args,timeoutMs),
  onTabChanged:listener=>operation.onTabChanged(listener),
 };
}
