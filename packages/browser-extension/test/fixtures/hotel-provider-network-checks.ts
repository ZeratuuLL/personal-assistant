import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {parseReadDocument} from '../../src/hotel/connector/graphql-policy.js';
import type {RequestTrace} from './hotel-provider-replay.js';

/** Expected transport additions are literal frozen recipes. Do not derive these
 * assertions from the registry that the actual executor is being tested against. */
export function assertRequestEnvelope(id:string, request:RequestTrace, init:RequestInit, query?:string) {
    // B3-M: Marriott's bodyless account GETs carry no connector-supplied header.
    const headers=new Headers(id.startsWith('hilton.')?{'accept':'application/json; charset=utf-8','content-type':'application/json; charset=utf-8','dx-platform':'web'}:id==='marriott.session'||id==='marriott.identity'?{}:{'accept':'application/json','content-type':'application/json'});
    for(const [key,value]of new Headers(request.init.headers))headers.set(key,value);
    assert.deepEqual([...new Headers(init.headers)].sort(),[...headers].sort(),id+' exact header set');
    if(request.init.body){
        const source=JSON.parse(request.init.body),actual=JSON.parse(String(init.body));
        if(query){
            assert.deepEqual(Object.keys(actual).sort(),['operationName','query','variables']);
            assert.equal(actual.query,query);
            const operation=source.operationName??/^\s*query\s+([A-Za-z_][A-Za-z_0-9]*)/.exec(query)?.[1];
            assert.equal(typeof operation,'string');assert.equal(actual.operationName,operation,id+' exact operation name');
            assert.deepEqual(actual.variables,source.variables,id+' exact private/public inputs');
        }else assert.deepEqual(actual,source,id+' exact request body');
    }else assert.equal(init.body,undefined,id+' bodyless request');
}

/** Clause 4a observation grammar, independently spelled out for the source's
 * redirect fixtures. This checks observation only; the dedicated URL suite also
 * checks all nine request-key matches before any navigation dispatch. */
export function expectedIhgRedirect(raw:unknown):{key:string;value:string}[]|null {
    if(typeof raw!=='string'||!raw||raw.length>8192||/[\x00-\x20\x7f#]/.test(raw))return null;
    try{
        decodeURIComponent(raw);const url=new URL(raw);
        if(url.origin!=='https://www.ihg.com'||url.pathname!=='/hotels/us/en/find-hotels/hotel-search'||url.username||url.password)return null;
        const keys=['qDest','qCiD','qCoD','qCiMy','qCoMy','qAdlt','qRms','qChld','qRtP','setPMCookies'];
        const segments=raw.includes('?')?raw.slice(raw.indexOf('?')+1).split('&'):[];
        if(segments.length>128)return null;
        const result:{key:string;value:string}[]=[],seen=new Set<string>();
        for(const [key,value]of url.searchParams){
            if(!keys.includes(key))continue;
            if(seen.has(key)||value.length>512||/[\x00-\x1f\x7f<>]|\bbearer\s|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|authorization|password|passcode|credential|username)\s*[:=]|[A-Za-z0-9.+_-]@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/i.test(value)||key==='setPMCookies'&&value!=='true')return null;
            seen.add(key);result.push({key,value});
        }
        return result;
    }catch{return null;}
}

// Native offers source consumes precisely these public families (source-shaped
// fixtures: ihg-public-contract-page.test.ts and ihg-distance-catalog.test.ts).
// This list does not import the production projection. GraphQL leaves below
// instead come from the exact original request's document, including aliases.
const offers=[
    /^startDate$|^endDate$/,
    /^hotels\.\*\.(?:hotelMnemonic|propertyCurrency)$/,
    /^hotels\.\*\.productDefinitions\.\*\.(?:inventoryTypeCode|inventoryTypeName|description|isAvailable|isDisplayable|productCode)$/,
    /^hotels\.\*\.ratePlanDefinitions\.\*\.(?:code|isRewardNight|areAmountsConfidential|name|providerDescription|additionalDescriptions.longRateName|isPackage|isLoyaltyIdRequired)$/,
    /^hotels\.\*\.rateDetails\.feeTaxDefinitions\.\*\.(?:id|name|formattedDescription|chargeFrequency|chargeUnit|computationType|currency|isPaidAtHotel|otaCodeType|parentTaxIds\.\*|values\.\*\.value)$/,
    /^hotels\.\*\.rateDetails\.offers\.\*\.(?:ratePlanCode|availableStatus|policies\.isRefundable|policies\.cancellationNoShow\.(?:description|deadline\.dateTime))$/,
    /^hotels\.\*\.rateDetails\.offers\.\*\.productUses\.\*\.(?:isMainProduct|quantity|inventoryTypeCode|period\.(?:start|end)|guestCounts\.\*\.(?:count|guestType)|rates\.(?:pricingFrequency|pricingMethod))$/,
    /^hotels\.\*\.rateDetails\.offers\.\*\.totalRate\.(?:amountAfterTax|average\.(?:baseAmount|amountAfterTax|basePlusExcludedFeesAmount)|feeTaxSubTotals\.\*\.(?:otaCodeType|isIncludedInRate|amount|feeTaxGroups\.\*\.(?:amount|feeTaxDefIds\.\*)))$/,
    /^hotels\.\*\.rateDetails\.offers\.\*\.rewardNights\.pointsOnly\.(?:totalPoints|averageDailyPoints|daily\.\*\.(?:stayDate|points))$/,
    /^hotels\.\*\.rateDetails\.offers\.\*\.rewardNights\.pointsCash\.(?:nonRefundable|options\.\*\.(?:depositId|consent|totalCash|averageDailyCash|totalPointsPurchased|totalPointsRedeemed|currency|totalPoints|averageDailyPoints|daily\.\*\.(?:stayDate|points)))$/,
];
export function fixturePublicLeaf(id:string,request:RequestTrace,path:(string|number)[]) {
    const name=path.map(v=>typeof v==='number'?'*':v).join('.'),query=request.init.body&&JSON.parse(request.init.body).query;
    if(query){const parsed=parseReadDocument(query);return path[0]==='data'&&!!parsed?.fields.some(field=>field.leaf&&field.responsePath===path.filter(v=>typeof v!=='number').slice(1).join('.'));}
    return id==='ihg.offers'&&offers.some(pattern=>pattern.test(name))||id==='ihg.destinations'&&/^\*\.(?:clarifiedLocation|latitude|longitude)$/.test(name);
}
export function excludedOfferTotal(value:any,path:(string|number)[]) {
    const hotel=value?.hotels?.[path[1] as number],offer=hotel?.rateDetails?.offers?.[path[4] as number];
    const plans=Array.isArray(hotel?.ratePlanDefinitions)?hotel.ratePlanDefinitions.filter((p:any)=>p?.code===offer?.ratePlanCode):[];
    return offer?.availableStatus!=='AVAILABLE'||offer?.rewardNights!==undefined||!plans.length||plans.slice(1).some((plan:any)=>!isDeepStrictEqual(plan,plans[0]))||plans[0]?.isRewardNight===true||plans[0]?.areAmountsConfidential===true;
}
export function assertPublicProjection(id:string,request:RequestTrace,result:any,value?:any) {
    const graph=request.init.body&&JSON.parse(request.init.body).query;
    const parsed=graph?parseReadDocument(graph):null;
    const identities:unknown[]=[];
    for(const cookie of [request.source?.cookie,request.afterCookie])if(typeof cookie==='string')try{const raw=cookie.split(';').find(v=>v.trim().startsWith('webGuestMetadata='));if(raw)identities.push(JSON.parse(decodeURIComponent(raw.trim().slice(17))).guestId);}catch{/* malformed metadata carries no identifier */}
    const tokens=(v:any)=>{if(!v||typeof v!=='object')return;for(const [key,child]of Object.entries(v)){if(key==='rateCategoryToken'&&(typeof child==='string'||typeof child==='number'))identities.push(child);else tokens(child)}};
    if(id.startsWith('hilton.'))tokens(value);
    const hidden=[request.source?.key,request.source?.cache,request.source?.uuid,...identities.map(v=>typeof v==='number'?String(v):v)].filter((v):v is string=>typeof v==='string'&&v.length>0);
    for(const cell of result.public){
        const path=cell.path.map((v:unknown)=>typeof v==='number'?'*':v).join('.');
        assert.ok(!['hilton.guest','marriott.session','marriott.identity','ihg.redirect'].includes(id),id+' no account public cells');
        assert.ok(!/(?:^|\.)(?:rateCategoryToken|searchContext)(?:\.|$)/.test(path),id+' private projection path');
        if(id==='ihg.offers'&&path.includes('.totalRate.'))assert.equal(excludedOfferTotal(value,cell.path),false,'reward/confidential/ambiguous totals stay private');
        if(parsed){
            const canonical=cell.path.filter((v:unknown)=>typeof v!=='number').slice(1).join('.');
            const response=(cell.responsePath??cell.path).filter((v:unknown)=>typeof v!=='number').slice(1).join('.');
            assert.equal(cell.path[0],'data');
            assert.ok(parsed.fields.some(field=>field.leaf&&field.path===canonical&&field.responsePath===response),id+' original query leaf '+path);
        }else if(id==='ihg.destinations')assert.match(path,/^\*\.(?:clarifiedLocation|latitude|longitude)$/);
        else if(id==='ihg.offers')assert.ok(offers.some(pattern=>pattern.test(path)),id+' native offers leaf '+path);
        else assert.fail(id+' unexpected public projection');
        if(typeof cell.value==='string')for(const secret of hidden)for(const spelling of new Set([secret,secret.normalize('NFKC'),secret.trim(),secret.normalize('NFKC').replace(/\s+/g,' ').trim()]))if(spelling)assert.ok(!cell.value.includes(spelling),id+' no private source reflection');
    }
}
