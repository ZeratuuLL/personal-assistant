import {validIhgSearchFormQuery,type IhgSearchFormQuery} from './ihg-search-page.js';
export const ihgDirectParameterKeys=['qDest','qCiD','qCoD','qCiMy','qCoMy','qAdlt','qRms','qChld','qRtP'] as const;
/** Diagnostic public navigation only. qDest is the original, unresolved request.
 * USD is a validated request constraint; this URL makes no currency assertion. */
export function ihgDirectResultsUrl(query:IhgSearchFormQuery):string|null{
 if(!validIhgSearchFormQuery(query))return null;
 const month=(value:string)=>String(Number(value.slice(5,7))-1).padStart(2,'0')+value.slice(0,4);
 const url=new URL('https://www.ihg.com/hotels/us/en/find-hotels/hotel-search');
 const values=[query.destination,String(Number(query.checkIn.slice(8))),String(Number(query.checkOut.slice(8))),month(query.checkIn),month(query.checkOut),String(query.adults),'1','0','6CBARC'];
 ihgDirectParameterKeys.forEach((key,index)=>url.searchParams.set(key,values[index]!));return url.href;
}
