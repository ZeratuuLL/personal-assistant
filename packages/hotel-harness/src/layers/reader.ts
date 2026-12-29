import type { InvocationAuth } from '../connector/recovery.js';
import type { ConnectorSeams } from '../providers/connector-run.js';
import type { PaymentKind } from '../types.js';
import type { LayerQuery } from './request.js';

/** The only amount labels (plan §1.6). */
export type AmountLabel='complete total verified'|'stay amount verified; additional fees unverified'|'cash taxes/fees unverified'|'as listed';
/** An amount exactly as the page shows it: displayed text, unit and tax wording; never computed. */
export interface ShownAmount {amount:string;unit:string;taxes?:string;label:AmountLabel}
/** A provider's private record of an item (codes, links, control recipes): saved in the cache for the
 * next level, never printed and never in ordinary JSON. */
interface Private {ref?:unknown}

/** Level 1: one results card. "not read" when the reader did not reach the card. `link`: the booking
 * link a source supplies for the card, exactly as it gave it (Expedia only).
 * `points`: the card's lowest points price where a source reads one; "not read" while its basis is
 * unverified. */
export interface SearchHotel extends Private {name:string;location?:string;distance?:string;price:ShownAmount|'no price shown'|'sold out'|'coming soon'|'not read';link?:string;points?:ShownAmount|'no points shown'|'not read'}
export interface SearchPage {hotels:SearchHotel[];coverage:string}
/** Level 2: one hotel's page. */
export interface RoomType extends Private {name:string;description?:string}
/** `timedOut`: an item left unread (or incomplete) by a page over the command's page step. */
type HotelRead<Information>=Private&({status:'read';address?:string;amenities:string[];information:Information;rooms:RoomType[];coverage?:string}|{status:'not read';reason:string;timedOut?:true});
/** As the provider reads it: `information` is the hotel-information page's text and when it was captured,
 * or `notRead`: the provider did not open the hotel page, by design (live 2026-12-22: Marriott's Ritz-Carlton
 * cards, whose hotel page is on another website), with the sentence saying so. Such a page is read for its
 * room types; its `amenities: []` and missing `address` then mean not read, never none. */
export type HotelPageRead=HotelRead<{text:string;capturedAt:string}|{notRead:string}>;
/** Level 3: one room of one hotel. `verified` holds one detail per requested verify rate, in order:
 * the deeper read's evidence, or that this site has none for it. `complete: false`: a requested mode
 * or deeper read reached no explicit outcome; the rates read are printed, the pair is not saved.
 * `points_note`: a signed-out reader's own reason it read no points prices for this room (the page
 * offered no points option), printed instead of dispatch's `noPointsShown`. */
export interface Rate extends Private {label:string;qualifier?:string;amount:ShownAmount;cancellation?:string;payment?:string}
export type RoomPageRead=Private&({status:'read';summary:string;description?:string;features:string[];rates:Rate[];verified:string[];complete?:false;timedOut?:true;points_note?:string}|{status:'no longer listed';listed:string[]}|{status:'not read';reason:string;timedOut?:true});
/** A room's rates as an earlier `rooms` read listed them. */
export type ListedRoom=RoomPageRead&{status:'read'};
export interface PointsBalance {program:string;balance:string}

/** What dispatch saves and renders: the reader's pages with the names they were selected by; at level 2
 * `information` is then the extraction from that text (step 1.6) or why it failed; at level 3
 * `listedAt` marks rates kept from the saved rooms result a verify read built on. */
export type HotelPage=HotelRead<{text:string}|{failure:string}|{notRead:string}>&{hotel:string};
/** `points_note`: a signed-out read asked for points prices and this room showed none (the reader's own reason, else dispatch's `noPointsShown`). */
export type RoomPage=RoomPageRead&{hotel:string;room:string;verify:string[];listedAt?:string;points_note?:string};

/** What one live provider run receives from its command. */
export interface LayerContext {signal?:AbortSignal;onHumanLogin?:(message:string)=>void;connector?:ConnectorSeams;invocation?:InvocationAuth}
/** `profile` absent: no account named; the run searches signed out (`LayerContext.invocation` is a no-profile one). */
interface Input {profile?:string;query:LayerQuery;payments:PaymentKind[]}
/** One provider's layered reads. Each call is one live provider run (session proof, work, proof) and
 * resolves only after its final proof and cleanup; it returns one page per selection, in order.
 * `open` returns each hotel's information page text: dispatch extracts from it after the read resolved.
 * `payments` are the query's payments this provider supports. A `rooms` pair with `verify` carries
 * `listed`, the saved fresh rooms result of that pair: the reader then performs only the site's deeper
 * read for those rates and returns that listing with their details as `verified`. A reader reads
 * `input.rooms` inside its work, never before: a rerun signed out gets the rooms without `listed`. */
export interface LayerReader {
 search(input:Input,context:LayerContext):Promise<SearchPage>;
 open(input:Input&{hotels:SearchHotel[]},context:LayerContext):Promise<HotelPageRead[]>;
 rooms(input:Input&{rooms:{hotel:HotelPage&{status:'read'};room:RoomType;verify:Rate[];listed?:ListedRoom}[]},context:LayerContext):Promise<RoomPageRead[]>;
 points(input:{profile:string},context:LayerContext):Promise<PointsBalance>;
}
