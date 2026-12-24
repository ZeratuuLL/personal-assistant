/** Delta's flight offers response, read through the generic network recorder. The local
 * successor of the extension's MAIN-world `deltaSearchObserver`: the same projection and
 * validation (transcribed unchanged below), fed by `network.observe` records of the policy's
 * `offers` rule instead of fetch/XHR wrappers.
 *
 * The recorder never exposes request bodies, so the search context the legacy observer read
 * from the request is built here from the query and checked against the response itself: the
 * trip type must give the query's leg count and every trip of the phase must be the phase's
 * route on its date. */
import type {DeltaOffersCapture, DeltaSearchQuery} from './search-protocol.js';
import type {CommandResults, Coverage} from '../../../../browser-extension/src/primitives/wire.js';
import {primitiveFailure, type PrimitiveGrantLike} from './dom.js';
import {flightTrace} from '../../flight-trace.js';

/** `coverage-missed` / `coverage-unknown`: the recorder's pre-install coverage (G0 v1.2) says a
 * matching request started before the install, or that it cannot tell. Either is a failed read,
 * final like the other refusals, and never an absence of offers. One exception, observed live:
 * G0 recomputes coverage on every read from the page's resource-timing buffer, which fills as
 * the results page loads, so `unknown` can appear after the capture was already proven. Once the
 * observer is settled (see `settle`), a later `unknown` keeps the capture; `missed` never does.
 * `observer-saturated`: the recorder dropped matching responses because the observer was full. */
export type DeltaObservation = {state: 'watching'} | {state: 'captured'; data: DeltaOffersCapture}
    | {state: 'provider-error' | 'invalid-response' | 'capture-too-large' | 'query-mismatch' | 'coverage-missed' | 'coverage-unknown' | 'observer-saturated'};
type Context = DeltaOffersCapture['context'];
type Store = {result: DeltaObservation};

/** The request context of a query's phase, as the legacy observer read it from the request. */
export function deltaOffersContext(q: DeltaSearchQuery, tripIndex: 0 | 1): Context {
    const legs = [{origin: q.origin, destination: q.destination, departure: q.depart + 'T00:00:00'}];
    if (q.returnDate != null) legs.push({origin: q.destination, destination: q.origin, departure: q.returnDate + 'T00:00:00'});
    return {legs, adults: q.adults, priceMode: 'CURRENCY', tripIndex, page: 1, pageSize: 50};
}

/** Projects one parsed response into the store, exactly as the legacy observer's `record`. */
export function recordDeltaOffers(store: Store, body: unknown, context: Context): void {
    const projection = projector(store);
    projection.record(body, context);
}

function projector(store: Store) {
    let active = true; void active;
    let invalidated = store.result.state !== "watching" && store.result.state !== "captured";
    // ---- transcribed from the extension observer (projection and validation) ----
 const sameContext=(a:DeltaOffersCapture['context'],b:DeltaOffersCapture['context'])=>JSON.stringify([a.legs,a.adults,a.priceMode,a.tripIndex])===JSON.stringify([b.legs,b.adults,b.priceMode,b.tripIndex]);
 const num=(v:unknown):number|null=>typeof v==='number'&&Number.isFinite(v)?v:typeof v==='string'&&/^\d+(?:\.\d+)?$/.test(v)?Number(v):null;
 const flag=(v:unknown):boolean|null=>typeof v==='boolean'?v:null;
 const code=(v:unknown):string|null=>typeof v==='string'&&/^[A-Z0-9_-]{1,32}$/.test(v)?v:null;
 const list=(v:unknown,max:number):any[]=>{if(!Array.isArray(v)||v.length>max)throw Error();return v;};
 const duration=(v:any,departure:unknown,arrival:unknown):number|null=>{
  if(!v||typeof v!=='object'||Array.isArray(v))return null;
  const entries=[v.dayCnt,v.hourCnt,v.minuteCnt].map(x=>x===undefined?0:num(x));
  if(entries.some(x=>x===null||!Number.isInteger(x)||x<0))return null;
  const [days,hours,minutes]=entries as number[];
  if(days!>7||hours!>168||minutes!>59)return null;
  const calendar=(stamp:unknown)=>{
   if(typeof stamp!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?$/.test(stamp))return null;
   const date=stamp.slice(0,10),value=Date.parse(date+'T00:00:00Z');
   return Number.isFinite(value)&&new Date(value).toISOString().slice(0,10)===date?value/86400000:null;
  };
  const from=calendar(departure),to=calendar(arrival);
  if(from===null||to===null||to-from!==days)return null;
  // Delta's dayCnt tracks the local calendar change; hourCnt already includes
  // elapsed hours. Adding days again double-counts overnight trips and legs.
  return hours!*60+minutes!;
 };
 const leg=(v:any)=>({origin:v.originAirportCode,destination:v.destinationAirportCode,departure:v.scheduledDepartureLocalTs,arrival:v.scheduledArrivalLocalTs,marketingCarrier:code(v.marketingCarrier?.carrierCode??v.carrierCode),operatingCarrier:code(v.operatingCarrier?.carrierCode),durationMinutes:duration(v.duration,v.scheduledDepartureLocalTs,v.scheduledArrivalLocalTs)});
 const segment=(v:any)=>{
  const parent=leg(v);
  // A missing parent duration is expected; a supplied malformed value is not.
  // Do not erase a contradiction into null and accept the child's duration.
  if(v.duration!==undefined&&parent.durationMinutes===null)throw Error();
  return {...parent,flightNumber:v.marketingCarrier?.carrierNum===undefined?null:String(v.marketingCarrier.carrierNum),legs:list(v.flightLeg,8).map(leg)};
 };
 const trip=(v:any)=>({origin:v.originAirportCode,destination:v.destinationAirportCode,departure:v.scheduledDepartureLocalTs,arrival:v.scheduledArrivalLocalTs,stops:num(v.stopCnt),durationMinutes:duration(v.totalTripTime,v.scheduledDepartureLocalTs,v.scheduledArrivalLocalTs),segments:list(v.flightSegment,8).map(segment)});
 const fare=(v:any)=>{
  const p=v.additionalOfferProperties??{},brandCodes:string[]=[],prices:{amount:number|null;label:string|null}[]=[];
  for(const item of list(v.offerItems??[],32))for(const retail of list(item.retailItems??[],32))for(const f of list(retail.retailItemMetaData?.fareInformation??[],32)){
   for(const b of list(f.brandByFlightLegs??[],32)){const c=code(b.brandId);if(c&&!brandCodes.includes(c))brandCodes.push(c);}
   const money=f.farePrice?.totalFarePrice?.currencyEquivalentPrice;
   if(money){const label=typeof money.formattedCurrencyAmt==='string'&&/^[\p{Sc}A-Z\d.,\s-]{1,40}$/u.test(money.formattedCurrencyAmt)?money.formattedCurrencyAmt:null;prices.push({amount:num(money.roundedCurrencyAmt),label});}
  }
  return {offered:flag(p.offered),soldOut:flag(v.soldOut??p.soldOut),refundable:flag(p.refundable),brandCodes,prices};
 };
 // Projection owns the field set; validate values before accepting or comparing
 // later pages, so a malformed response cannot leave an earlier USD proof alive.
 const airport=(v:unknown)=>typeof v==='string'&&/^[A-Z]{3}$/.test(v);
 const stamp=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?$/.test(v);
 const integer=(v:unknown,max=10000)=>typeof v==='number'&&Number.isInteger(v)&&v>=0&&v<=max;
 const optionalInteger=(v:unknown,max=10000)=>v===null||integer(v,max);
 const validLeg=(v:DeltaOffersCapture['offers'][number]['trips'][number]['segments'][number]['legs'][number])=>airport(v.origin)&&airport(v.destination)&&stamp(v.departure)&&stamp(v.arrival)&&optionalInteger(v.durationMinutes);
 const validProjected=(v:DeltaOffersCapture)=>v.context.legs.length>0&&v.context.legs.every(l=>airport(l.origin)&&airport(l.destination)&&stamp(l.departure))&&integer(v.context.adults,9)&&v.context.adults>0&&integer(v.context.tripIndex,1)&&optionalInteger(v.context.page)&&optionalInteger(v.context.pageSize)&&optionalInteger(v.page)&&optionalInteger(v.pageResultCount)&&optionalInteger(v.resultsPerRequest)&&v.offers.every(o=>o.trips.length>0&&o.trips.every(t=>airport(t.origin)&&airport(t.destination)&&stamp(t.departure)&&stamp(t.arrival)&&optionalInteger(t.durationMinutes)&&optionalInteger(t.stops,8)&&t.segments.length>0&&t.segments.every(s=>validLeg(s)&&(s.flightNumber===null||/^\d{1,5}$/.test(s.flightNumber))&&s.legs.length>0&&s.legs.every(validLeg)))&&o.fares.every(f=>f.prices.every(p=>p.amount===null||typeof p.amount==='number'&&Number.isFinite(p.amount)&&p.amount>=0&&p.amount<=1000000)));
 const fail=(state:'provider-error'|'invalid-response'|'capture-too-large'|'query-mismatch')=>{if(active){invalidated=true;store!.result={state};}};
 const record=(body:unknown,context:Context)=>{
  if(!active||invalidated)return;
  try{
   const data=(body as any)?.data?.gqlSearchOffers;
   if(!data){fail(Array.isArray((body as any)?.errors)?'provider-error':'invalid-response');return;}
   const meta=data.offerDataList??{},props=meta.responseProperties??{};
   const projected:DeltaOffersCapture={context,offers:list(data.gqlOffersSets,250).map(o=>({trips:list(o.trips,2).map(trip),fares:list(o.offers,100).map(fare)})),currencyCodes:list(meta.pricingOptions??[],5).map(p=>{const c=p.pricingOptionDetail?.currencyCode;if(typeof c!=='string'||!/^[A-Z]{3}$/.test(c))throw Error();return c;}),tripType:code(props.tripTypeText),page:num(props.resultsPageNum),pageResultCount:num(props.pageResultCnt),resultsPerRequest:num(props.resultsPerRequestNum)};
   if(!validProjected(projected)){fail('invalid-response');return;}
   if(JSON.stringify(projected).length>750000){fail('capture-too-large');return;}
   // Keep the first page, but later evidence must not contradict it. A mode,
   // query or currency change invalidates proof instead of leaving stale USD.
   if(store!.result.state==='captured'){
    if(!sameContext(store!.result.data.context,context)){fail('query-mismatch');return;}
    if(!projected.currencyCodes.length||projected.currencyCodes.some(c=>c!=='USD')||JSON.stringify([...new Set(projected.currencyCodes)].sort())!==JSON.stringify([...new Set(store!.result.data.currencyCodes)].sort())){fail('invalid-response');return;}
   }else store!.result={state:'captured',data:projected};
  }catch{fail('invalid-response');}
 };
    return {record, validProjected, airport, stamp};
}

/** The response's own evidence for the phase: trip type gives the leg count, and every trip is
 * the phase leg's route departing on its date. */
function responseMatchesContext(projected: DeltaOffersCapture, context: Context): boolean {
    const leg = context.legs[context.tripIndex];
    const legs = projected.tripType === 'ROUND_TRIP' ? 2 : projected.tripType === 'ONE_WAY' ? 1 : null;
    return !!leg && legs === context.legs.length && projected.offers.every(o => o.trips.every(t => t.origin === leg.origin && t.destination === leg.destination && t.departure.slice(0, 10) === leg.departure.slice(0, 10)));
}

/** The offers observer for a newly bound document handle (search.ts), installed on `document` for
 * `context`. `previous`: the observer of the earlier handle, and whether this is still the phase it
 * held. When that phase began in it (`reset`, live r34), it hands its count over after this install
 * (`handOver`); otherwise it is stopped first, as for any new document. */
export async function deltaObserverFor(grant: PrimitiveGrantLike, document: string, context: Context, tab: string,
    previous?: {samePhase: boolean; watch: DeltaOffersObserver}): Promise<DeltaOffersObserver> {
    const handing = deltaHandsOver(previous);
    if (!handing) await previous?.watch.stop();
    const watch = new DeltaOffersObserver(grant, context);
    await watch.install(document);
    if (handing && await previous!.watch.handOver(tab, watch)) watch.inherit();
    return watch;
}
/** Whether `previous` would hand over to a new handle's observer (`deltaObserverFor`): it is still
 * the phase it held, and that phase began in it on a clean read. */
export const deltaHandsOver = (previous?: {samePhase: boolean; watch: DeltaOffersObserver}): boolean => !!previous?.samePhase && previous.watch.phaseStarted;
/** The finalization refusals that only mean "no proof": a replaced or unverifiable document
 * (`document-changed`), a spent or foreign handle (`stale-handle`), and a build without the
 * command, whose executor answers it as an unknown frame (`invalid-input`, which the client sees
 * as a reply naming another command, which client.ts rejects as `oversized`). Cancellation,
 * timeouts, a closed tab and connection loss stay failures of the search.
 * Decision (r34 review): no capability gate. Flight lanes negotiate no
 * `browser-primitives.observer-finalize.v1` (lane-wire.ts `flightLaneCapabilities`), and adding
 * it would need an extension change. An older build's refusal gives today's coverage-missed, never
 * a false proof, so that refusal is the fallback. */
const finalizeRefusals: readonly string[] = ['document-changed', 'stale-handle', 'invalid-input', 'oversized'];

/** Watches the bound document's offers responses for one search phase. */
export class DeltaOffersObserver {
    readonly store: Store = {result: {state: 'watching'}};
    private observer: string | null = null;
    private seen = new Set<number>();
    /** The record the store captured, and whether the latest list read could settle coverage. */
    private captured: number | null = null;
    private settleable = false;
    private settled = false;
    private tolerated = 0;
    /** The records listed when this phase began in this observer (`reset`), on a clean read only
     * (`unobserved`, active, unsaturated); null otherwise. */
    private baseline: number | null = null;
    /** The recorder's expiry, as its install reported it. */
    private expiresAt = 0;
    /** Pre-install coverage proven by the predecessor's continuous count (`handOver`). */
    private inherited = false;
    constructor(private readonly grant: PrimitiveGrantLike, private context: Context) {}
    async install(document: string, ms = 600_000): Promise<void> {
        const installed = await this.grant.call('network.observe', {document, rule: 'offers', ms});
        this.observer = installed.observer; this.expiresAt = installed.expiresAt;
        this.captured = null; this.settleable = false; this.settled = false; this.baseline = null; this.inherited = false;
        this.cover(installed.coverage);
    }
    /** Settles pre-install coverage for this observer (one document) and phase. Only when the
     * latest list read showed `unobserved` coverage with the captured record complete and status
     * 200, and the caller has just matched that read's row proof against the page's rows. */
    settle(): void { if (this.settleable && this.store.result.state === 'captured') this.settled = true; }
    /** A new phase in the same document (the return results after the outbound selection): the
     * records seen so far are set aside and the store restarts, but the observer and its install
     * time stay, so its coverage still covers the document from the first install. A reinstall
     * would always report the earlier phase's own request as missed. */
    async reset(context: Context): Promise<void> {
        this.flushTolerated();
        this.context = context; this.store.result = {state: 'watching'};
        this.captured = null; this.settleable = false; this.settled = false;
        if (this.observer) {
            const read = await this.grant.call('network.read', {observer: this.observer, maxChars: 1});
            for (const r of read.records) this.seen.add(r.record);
            this.baseline = read.coverage === 'unobserved' && read.active && !read.saturated ? read.records.length : null;
            this.cover(read.coverage, read.saturated);
        }
    }
    /** The records this recorder has listed so far, unsaturated; null otherwise. A count only: the
     * store and the records seen are untouched. */
    async listed(): Promise<number | null> {
        if (!this.observer) return null;
        const read = await this.grant.call('network.read', {observer: this.observer, maxChars: 1});
        return read.saturated ? null : read.records.length;
    }
    /** Whether a phase began in this observer (`reset`): only then can it hand over (`handOver`). */
    get phaseStarted(): boolean { return this.baseline !== null; }
    /** Observed live (r34; the in-page move confirmed on the page): G0 retires a tab's document
     * handles on any URL change, so Delta's same-document move from the outbound to the return
     * results binds a new handle, whose observer reads `missed` from the outbound phase's own
     * request in the same page. This observer, reset for the phase before the move on a clean read
     * (`baseline`), is finalized instead of stopped, once, after the `successor`'s install and a
     * count of the successor's records (`listed`, at S). Its page recorder keeps counting through
     * the URL change until the finalization (F > S). Every response after the reset is in this
     * count, and those after the successor's install up to S are also the successor's `listed`. So
     * `count - baseline === listed` holds only if no matching response arrived from the reset
     * until the successor's install, and none from S to F: the successor then holds every response
     * of the phase (a request started before its install is recorded on its response).
     * The proof also needs this recorder whole through F: its own pre-install coverage still
     * `unobserved`, unsaturated, and not expired. The successor then has exactly the coverage this
     * one would have had had the handle not changed (the design of `reset`). Any other outcome,
     * or an expected refusal (`finalizeRefusals`: a real document replacement, an older build),
     * proves nothing, and the old observer is stopped. Spent either way. */
    async handOver(tab: string, successor: DeltaOffersObserver): Promise<boolean> {
        this.flushTolerated();
        if (!this.observer) return false;
        const observer = this.observer, baseline = this.baseline, expiresAt = this.expiresAt; this.observer = null;
        const listed = await successor.listed();
        let counts: CommandResults['network.finalize'] | null = null;
        try { counts = await this.grant.call('network.finalize', {observer, tab}); }
        catch (error) { if (!finalizeRefusals.includes(primitiveFailure(error)?.code ?? '')) throw error; }
        const live = Date.now() < expiresAt;
        const cause = counts === null ? 'refused' : counts.coverage !== 'unobserved' || counts.saturated !== 0 || !live ? 'incomplete' :
            baseline === null || listed === null || counts.count - baseline !== listed ? 'counted' : 'proven';
        if (counts === null) await this.grant.call('network.stop', {observer}).catch(() => undefined);
        // Value-free: the outcome and counts only.
        flightTrace('search', 'delta-offers-handover', 'point', {source: 'delta', cause,
            counts: counts === null ? {} : {records: counts.count, baseline: baseline ?? -1, listed: listed ?? -1, saturated: counts.saturated, live: live ? 1 : 0}});
        return cause === 'proven';
    }
    /** The predecessor's `handOver` proved this observer's pre-install coverage for the phase. The
     * install's `missed` or `unknown` (the earlier phase's request in the same page) is cleared, and
     * later ones, which concern only requests before the install, no longer fail a read; saturation
     * still does. Called right after the install, before any read. */
    inherit(): void {
        this.inherited = true;
        if (this.store.result.state === 'coverage-missed' || this.store.result.state === 'coverage-unknown') this.store.result = {state: 'watching'};
    }
    /** `missed` coverage or a saturated recorder fails the read, whatever was captured. `unknown`
     * does too, unless this observer's coverage is settled for the current phase. Inherited
     * coverage (`inherit`) leaves only saturation. */
    private cover(coverage: Coverage | undefined, saturated?: number): boolean {
        const failed = (state: 'coverage-missed' | 'coverage-unknown' | 'observer-saturated') => { this.store.result = {state}; this.settled = false; this.settleable = false; return true; };
        const full = saturated !== undefined && saturated > 0;
        if (this.inherited) return full ? failed('observer-saturated') : false;
        if (coverage === 'missed') return failed('coverage-missed');
        if (full) return failed('observer-saturated');
        if (coverage !== 'unknown') return false;
        if (this.settled && this.store.result.state === 'captured') { this.tolerated++; return false; }
        return failed('coverage-unknown');
    }
    private flushTolerated(): void {
        if (!this.tolerated) return;
        flightTrace('search', 'delta-offers-coverage-tolerated', 'point', {source: 'delta', cause: 'coverage-unknown', counts: {reads: this.tolerated}});
        this.tolerated = 0;
    }
    /** Reads new complete records into the store and returns the current observation. */
    async read(): Promise<DeltaObservation> {
        if (!this.observer) return this.store.result;
        const state = this.store.result.state;
        if (state === 'coverage-missed' || state === 'coverage-unknown' || state === 'observer-saturated') return this.store.result;
        const {records, coverage, saturated} = await this.grant.call('network.read', {observer: this.observer, maxChars: 1});
        this.settleable = false;
        if (this.cover(coverage, saturated)) { this.traceState(records.length); return this.store.result; }
        const fresh = records.filter(x => !this.seen.has(x.record)).sort((a, b) => a.record - b.record);
        for (const r of fresh) {
            if (this.store.result.state !== 'watching' && this.store.result.state !== 'captured') break;
            // G0 `complete`: the response body has been captured whole (the same on every chunk).
            // A record still loading is read on a later call, in order.
            if (!r.complete) break;
            this.seen.add(r.record);
            if (r.status !== 200) { this.store.result = {state: 'provider-error'}; break; }
            if (r.truncated || r.bodyChars > 2_000_000) { this.store.result = {state: 'capture-too-large'}; break; }
            let text = '';
            try {
                // Chunks until the whole body is read; `complete` says nothing about a chunk's end.
                for (let offset = 0; offset < r.bodyChars;) {
                    const read = await this.grant.call('network.read', {observer: this.observer, record: r.record, offset});
                    if (this.cover(read.coverage, read.saturated)) break;
                    const chunk = read.records.find(x => x.record === r.record);
                    if (!chunk || chunk.chunk === null) throw Error('unreadable');
                    if (!chunk.chunk.length) throw Error('stalled');
                    text += chunk.chunk; offset += chunk.chunk.length;
                }
                if (this.store.result.state !== 'watching' && this.store.result.state !== 'captured') break;
                const before = this.store.result.state;
                this.accept(JSON.parse(text));
                if (before === 'watching' && (this.store.result as DeltaObservation).state === 'captured') this.captured = r.record;
            } catch (error) {
                if (primitiveFailure(error)) throw error;
                this.store.result = {state: 'invalid-response'};
            }
        }
        const last = fresh.at(-1);
        this.traceState(records.length, last?.status, last?.bodyChars);
        // This one read can settle coverage: `unobserved`, and the captured record complete with 200.
        const held = records.find(x => x.record === this.captured);
        this.settleable = coverage === 'unobserved' && this.store.result.state === 'captured' && !!held && held.complete && held.status === 200;
        return this.store.result;
    }
    private traced = '';
    /** Value-free: the observation state and record count when either changes, with the newest
     * record's status and body size. Never a body, URL or header. */
    private traceState(records: number, status?: number, bodyChars?: number): void {
        const key = this.store.result.state + ':' + records;
        if (key === this.traced) return;
        this.traced = key;
        flightTrace('search', 'delta-offers', 'point', {source: 'delta', cause: this.store.result.state, counts: {records, seen: this.seen.size, ...(status === undefined ? {} : {status}), ...(bodyChars === undefined ? {} : {'body-chars': bodyChars})}});
    }
    /** One parsed response body: projected and validated like the legacy observer, then held to
     * the response's own evidence for this phase. */
    accept(body: unknown): void {
        // Every response is first held to its own evidence (route, date, trip type), the first and
        // every later one; the store then checks a later response's currency against the first.
        const own: Store = {result: {state: 'watching'}};
        recordDeltaOffers(own, body, this.context);
        if (own.result.state !== 'captured') { this.store.result = own.result; return; }
        if (!responseMatchesContext(own.result.data, this.context)) { this.store.result = {state: 'query-mismatch'}; return; }
        recordDeltaOffers(this.store, body, this.context);
    }
    async stop(): Promise<void> {
        this.flushTolerated();
        if (!this.observer) return;
        const observer = this.observer; this.observer = null;
        await this.grant.call('network.stop', {observer}).catch(() => undefined);
    }
}
