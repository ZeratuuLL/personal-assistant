import { sourceCatalog, requireSource, type SourceName, type SourceSearchFlow } from '../sources.js';
import type { FlightSearch, SearchResult } from '../types.js';
import { checkAlaskaAuthentication, loginAlaska, searchAlaska } from './alaska.js';
export interface SourceAdapter {
  id: SourceName;
  flow: SourceSearchFlow;
  checkAuthentication(profile:string):Promise<void>;
  login(profile:string,ready:()=>Promise<void>):Promise<void>;
  search(query:FlightSearch):Promise<SearchResult>;
}
const adapters:Record<SourceName,SourceAdapter>={alaska:{id:'alaska',flow:sourceCatalog.alaska.flow,checkAuthentication:checkAlaskaAuthentication,login:loginAlaska,search:searchAlaska}};
export function adapterFor(source:SourceName):SourceAdapter { return adapters[requireSource(source)]; }
export { sourceCatalog };
