import {buildMarriottDirectResultsUrl,matchesMarriottRequestedUrl,validMarriottPublicQuery,type MarriottPublicQuery} from './marriott-public-query.js';
import {marriottPublicPriceUrlsEquivalent} from './marriott-price-url-change.js';

// Points variants of the requested Marriott results URL. Production never navigates
// to these: they only accept the website's own transition after its native search.
export function buildMarriottPointsUrl(query:MarriottPublicQuery):string|null {
 const cash=buildMarriottDirectResultsUrl(query);if(!cash)return null;
 const url=new URL(cash);url.searchParams.set('useRewardsPoints','true');return url.href;
}
/** The managed cash URL with exactly one useRewardsPoints=true (cash presentation rules). */
export function matchesMarriottPointsUrl(href:string,query:MarriottPublicQuery):boolean {
 if(!validMarriottPublicQuery(query))return false;
 try{
  const actual=new URL(href);if(actual.searchParams.getAll('useRewardsPoints').length!==1||actual.searchParams.get('useRewardsPoints')!=='true')return false;
  const copy=new URL(href);copy.searchParams.set('useRewardsPoints','false');
  return matchesMarriottRequestedUrl(copy.href,query.destination,query)&&marriottPublicPriceUrlsEquivalent(buildMarriottPointsUrl(query),href);
 }catch{return false;}
}
// The website's own points document: same origin and results path, exactly one
// useRewardsPoints=true, destination/occupancy/length of stay exactly as in the cash
// URL, and every redundant date field once with the requested date in its observed
// format (MM/DD/YYYY, or YYYY-MM-DD for t-start/t-end), so no stale field can disagree.
const semanticKeys=['destinationAddress.destination','roomCount','numAdultsPerRoom','childrenCount','lengthOfStay'];
const semanticDates:[string,'checkIn'|'checkOut','MM/DD/YYYY'|'YYYY-MM-DD'][]=[['fromDate','checkIn','MM/DD/YYYY'],['fromDateDefaultFormat','checkIn','MM/DD/YYYY'],['t-start','checkIn','YYYY-MM-DD'],
 ['toDate','checkOut','MM/DD/YYYY'],['toDateDefaultFormat','checkOut','MM/DD/YYYY'],['fromToDate_submit','checkOut','MM/DD/YYYY'],['t-end','checkOut','YYYY-MM-DD']];
export function marriottSemanticPointsUrl(href:string,cashHref:string,query:MarriottPublicQuery):boolean {
 if(!validMarriottPublicQuery(query)||typeof href!=='string'||href.length>8192)return false;
 try{
  const actual=new URL(href),cash=new URL(cashHref);
  if(/[\x00-\x20\x7f]/.test(href)||!['','#/0/'].includes(actual.hash)||[...actual.searchParams].length>128)return false;
  if(actual.origin!==cash.origin||actual.pathname!=='/search/findHotels.mi'||actual.username||actual.password)return false;
  if(actual.searchParams.getAll('useRewardsPoints').length!==1||actual.searchParams.get('useRewardsPoints')!=='true')return false;
  if(!semanticKeys.every(key=>actual.searchParams.getAll(key).length===1&&cash.searchParams.getAll(key).length===1&&actual.searchParams.get(key)===cash.searchParams.get(key)))return false;
  const render=(date:string,format:'MM/DD/YYYY'|'YYYY-MM-DD')=>format==='YYYY-MM-DD'?date:date.slice(5,7)+'/'+date.slice(8,10)+'/'+date.slice(0,4);
  return semanticDates.every(([key,field,format])=>actual.searchParams.getAll(key).length===1&&actual.searchParams.get(key)===render(query[field],format));
 }catch{return false;}
}
