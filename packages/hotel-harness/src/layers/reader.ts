import type { SearchContext } from '../providers/provider.js';
import type { PaymentKind } from '../types.js';
import type { LayerQuery } from './request.js';

/** The only amount labels (plan §1.6). */
export type AmountLabel='complete total verified'|'stay amount verified; additional fees unverified'|'cash taxes/fees unverified'|'as listed';
/** An amount exactly as the page shows it: displayed text, unit and tax wording; never computed. */
export interface ShownAmount {amount:string;unit:string;taxes?:string;label:AmountLabel}
/** A provider's private record of an item (codes, links, control recipes): saved in the cache for the
 * next level, never printed and never in ordinary JSON. */
interface Private {ref?:unknown}

/** Level 1: one results card. "not read" when the reader did not reach the card. */
export interface SearchHotel extends Private {name:string;location?:string;distance?:string;price:ShownAmount|'no price shown'|'not read'}
export interface SearchPage {hotels:SearchHotel[];coverage:string}
/** Level 2: one hotel's page. `information` is the hotel-information extraction (step 1.6). */
export interface RoomType extends Private {name:string;description?:string}
export type HotelPageRead=Private&({status:'read';address?:string;amenities:string[];information:{text:string}|{failure:string};rooms:RoomType[];coverage?:string}|{status:'not read';reason:string});
/** Level 3: one room of one hotel. `verified` holds one detail per requested verify rate, in order:
 * the deeper read's evidence, or that this site has none for it. */
export interface Rate extends Private {label:string;qualifier?:string;amount:ShownAmount;cancellation?:string;payment?:string}
export type RoomPageRead=Private&({status:'read';summary:string;description?:string;features:string[];rates:Rate[];verified:string[]}|{status:'no longer listed';listed:string[]}|{status:'not read';reason:string});
export interface PointsBalance {program:string;balance:string}

/** What dispatch saves and renders: the reader's pages with the names they were selected by. */
export type HotelPage=HotelPageRead&{hotel:string};
export type RoomPage=RoomPageRead&{hotel:string;room:string;verify:string[]};

export type LayerContext=Omit<SearchContext,'refresh'>;
interface Input {profile:string;query:LayerQuery;payments:PaymentKind[]}
/** One provider's layered reads. Each call is one live provider run (session proof, work, proof) and
 * resolves only after its final proof and cleanup; it returns one page per selection, in order.
 * `payments` are the query's payments this provider supports. */
export interface LayerReader {
 search(input:Input,context:LayerContext):Promise<SearchPage>;
 open(input:Input&{hotels:SearchHotel[]},context:LayerContext):Promise<HotelPageRead[]>;
 rooms(input:Input&{rooms:{hotel:HotelPage&{status:'read'};room:RoomType;verify:Rate[]}[]},context:LayerContext):Promise<RoomPageRead[]>;
 points(input:{profile:string},context:LayerContext):Promise<PointsBalance>;
}
