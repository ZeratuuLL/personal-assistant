// Local United fare interpretation. The page reports bounded native facts
// (cell codes and availability, fare-group codes, amounts and the "From"
// marker); every product name, family expectation, price-scope rule and
// unsupported-product decision lives here. Pure: no DOM, timers or I/O.
import {matchesCaptureTier,type CaptureScope,type Tier} from '../capture-scope.js';
import {unitedProducts,unitedProductCabin,unitedProductTier,unitedCabins,type UnitedCabin,type UnitedColumn,type UnitedFare,type UnitedFareCode,type UnitedOption,type UnitedPageRow,type UnitedProduct,type UnitedRow,type UnitedSegment,type UnitedSearchQuery} from '../providers/united/protocol.js';

export type {UnitedFareCode};
export type UnitedPhase='outbound'|'return';

/** The default panel allowance for both the page timer and the local race. */
export const unitedPanelWaitMs=5000;

const products=Object.keys(unitedProducts) as UnitedProduct[];
const productByCode=new Map<string,UnitedProduct>(products.map(p=>[unitedProducts[p],p]));
const families=new Map<UnitedCabin,UnitedFareCode[]>(unitedCabins.map(c=>[c,products.filter(p=>unitedProductCabin(p)===c).map(p=>unitedProducts[p])]));
// Observed result-cell codes that name a supported cabin under another code.
const cellAliases:Record<string,UnitedCabin>={'ECONOMY':'ECO-BASIC','MIN-BUSINESS-OR-FIRST-UNRESTRICTED':'MIN-BUSINESS-OR-FIRST','MIN-BUSINESS-OR-FIRST-BASIC':'MIN-BUSINESS-OR-FIRST'};
// Observed Premium Plus Basic column. It has no supported exact product.
const unavailableOnlyCell='ECO-PREMIUM-BASIC';
// The First column whose lowest fare is First Base ("Base (Most restrictive)" on the page). A capture that
// excludes First skips it.
export const unitedFirstBaseCell='MIN-BUSINESS-OR-FIRST-BASIC';

export const unitedFareProduct=(code:string):UnitedProduct|null=>productByCode.get(code)??null;
export const unitedFareCode=(product:UnitedProduct):UnitedFareCode=>unitedProducts[product];
export const unitedFamily=(cabin:UnitedCabin):readonly UnitedFareCode[]=>families.get(cabin)!;

/** Canonical cabin of a result-grid cell code, or null when unsupported. */
export function unitedCellCabin(code:string):UnitedCabin|null {
 const cabin=cellAliases[code]??code;
 return (unitedCabins as readonly string[]).includes(cabin)?cabin as UnitedCabin:null;
}

/** One visible result-grid cell as the page summarizes it: its native code
 * and whether it is exactly one enabled fare button, exactly one "Not
 * available" marker without a button, or anything else. */
export type UnitedCellFact=UnitedColumn;

/** Whether a validated capture excludes First: it has tiers and First is not among them.
 * It holds in every step, the selected-outbound control row included, unless the
 * selected outbound fare is itself First. The selected fare still needs its own product. */
export function unitedFirstExcluded(scope:{tiers?:readonly string[]}|undefined,query:Pick<UnitedSearchQuery,'outboundFare'>):boolean {
 return scope?.tiers!==undefined&&!scope.tiers.includes('First')&&(query.outboundFare===null||unitedProductCabin(query.outboundFare)!=='MIN-BUSINESS-OR-FIRST');
}

/** What an available column that was not read may hold, by its code: how the result names it,
 * the fares it may be, and their tiers as alternatives. An unknown code says nothing about its cabin. */
export function unitedUnreadColumn(code:string):{cabin:string;products:readonly UnitedProduct[];tiers:Tier[][]} {
 if(code===unitedFirstBaseCell)return {cabin:'First',products:['First Base','First Standard','First Flexible'],tiers:[['First']]};
 if(code===unavailableOnlyCell)return {cabin:'Premium Plus',products:['Premium Plus Standard','Premium Plus Flexible'],tiers:[['Saver'],['Main']]};
 return {cabin:'Other cabin',products,tiers:[['Saver'],['Main'],['First']]};
}
/** The row's unread columns that may hold a fare the capture asks for. */
export const unitedUnreadInScope=(row:Pick<UnitedRow,'columnsNotRead'>,scope:CaptureScope|undefined):string[]=>(row.columnsNotRead??[]).filter(code=>unitedUnreadColumn(code).tiers.some(tiers=>tiers.every(tier=>matchesCaptureTier(scope,tier))));
/** One flight as captured, or null when it has neither a fare the capture asks for nor a column that may
 * hold one. The control row, whose outbound fare is being chosen, keeps everything. */
export function unitedCapturedOption(row:UnitedRow,segments:UnitedSegment[],fares:readonly UnitedFare[],scope:CaptureScope|undefined,control:boolean):UnitedOption|null {
 const {columnsNotRead=[],...summary}=row,notRead=control?columnsNotRead:unitedUnreadInScope(row,scope);
 const kept=fares.filter(f=>control||matchesCaptureTier(scope,unitedProductTier(f.product)));
 return kept.length||notRead.length?{...summary,segments,fares:kept,...(notRead.length?{columnsNotRead:notRead}:{})}:null;
}
/** The chosen fare on its flight. One that may be in an unread column is not one that is no longer offered. */
export function unitedChosenFare(option:{fares:readonly UnitedFare[];columnsNotRead?:readonly string[]},product:UnitedProduct):'offered'|'not-read'|'not-offered' {
 return option.fares.some(f=>f.product===product)?'offered':option.columnsNotRead?.some(code=>unitedUnreadColumn(code).products.includes(product))?'not-read':'not-offered';
}
/** A list whose only fares are in unread columns: not understood, rather than a list without fares. */
export const unitedNothingRead=(faresRead:number,options:readonly {columnsNotRead?:readonly string[]}[]):boolean=>faresRead===0&&options.some(o=>!!o.columnsNotRead?.length);

/** Selectable cabins of one result row in page order, with its available columns that cannot be read
 * (seen live on 2026-12-28: one such column lost a list of 20 flights), or an unsupported-products refusal.
 * A malformed cell or two columns of one cabin may mean that the row was misread, so they refuse it.
 * firstExcluded: the validated capture scope has tiers and First is not among them; there only the
 * First Base column is passed over. */
export function unitedRowCabins(cells:readonly UnitedCellFact[],firstExcluded=false):{state:'cabins';cabins:UnitedCabin[];columnsNotRead?:string[]}|{state:'error';reason:'unsupported-products'} {
 const refuse={state:'error',reason:'unsupported-products'} as const;
 // Shape and duplicates are checked before anything is passed over, first the page's own codes.
 if(new Set(cells.map(c=>c.code)).size!==cells.length)return refuse;
 // Then two codes of one cabin; an available Premium Plus Basic column conflicts with Premium Plus.
 const named=cells.map(c=>c.code===unavailableOnlyCell&&c.state==='available'?'ECO-PREMIUM':unitedCellCabin(c.code)??c.code);
 if(new Set(named).size!==named.length)return refuse;
 const cabins:UnitedCabin[]=[],columnsNotRead:string[]=[];let excludedInventory=false;
 for(const cell of cells){
  const cabin=unitedCellCabin(cell.code);
  const excluded=firstExcluded&&cell.code===unitedFirstBaseCell;
  if(cell.state==='malformed'||firstExcluded&&!cabin&&cell.code!==unavailableOnlyCell)return refuse;
  if(excluded){excludedInventory||=cell.state==='available';continue;}
  if(cell.state==='not-available')continue;
  if(!cabin){if(firstExcluded)return refuse;columnsNotRead.push(cell.code);continue;}
  cabins.push(cabin);
 }
 // A valid row whose only inventory is excluded First contributes no candidate;
 // the caller skips cabins outside the capture scope.
 return cabins.length||columnsNotRead.length||excludedInventory?{state:'cabins',cabins,...(columnsNotRead.length?{columnsNotRead}:{})}:refuse;
}

/** A page row with its columns named by the policy, or null when the policy refuses it. */
export function unitedNamedRow({columns,...row}:UnitedPageRow,firstExcluded:boolean):UnitedRow|null {
 const decided=unitedRowCabins(columns,firstExcluded);if(decided.state==='error')return null;
 const {state:_state,...named}=decided;return {...row,...named};
}
/** The row with one of its cabins' columns left unread instead. */
export function unitedLeftUnread(row:UnitedRow,code:string):UnitedRow {
 return {...row,cabins:row.cabins.filter(c=>c!==unitedCellCabin(code)),columnsNotRead:[...row.columnsNotRead??[],code]};
}
/** Whether a failed panel may leave its column unread rather than stop the search, once the page shows that it
 * is open: only First Base, whose panel was seen on one flight (2026-12-28), and only for what the panel shows. */
export const unitedPanelMayStayUnread=(code:string|null,reason:string):code is string=>code===unitedFirstBaseCell&&(reason==='timed-out'||reason==='fare-unrecognized');

/** Native code of the available column that offers a cabin, or null. */
export function unitedCabinColumn(cells:readonly UnitedCellFact[],cabin:UnitedCabin):string|null {
 const found=cells.filter(c=>c.state==='available'&&unitedCellCabin(c.code)===cabin);
 return found.length===1?found[0]!.code:null;
}

/** Fare-group codes a complete panel shows for one cabin cell. */
export function unitedExpectedFareCodes(input:{query:UnitedSearchQuery;phase:UnitedPhase;cabin:UnitedCabin;cellCode:string}):UnitedFareCode[]|null {
 const {query,phase,cabin,cellCode}=input;
 if(unitedCellCabin(cellCode)!==cabin)return null;
 // A flexible-only First cell offers only the flexible fare.
 if(cellCode==='MIN-BUSINESS-OR-FIRST-UNRESTRICTED')return ['MIN-BUSINESS-OR-FIRST-UNRESTRICTED'];
 // First Base belongs to its own column alone, there with both other fares (seen one way on 2026-12-28).
 // A return is expected to be the same, which has not been seen; unlike Economy Basic, nothing shows that it
 // depends on the outbound fare.
 const family=unitedFamily(cabin).filter(c=>c!==unitedFirstBaseCell||cellCode===unitedFirstBaseCell);
 // Basic is absent from an Economy-coded cell and from a return whose
 // selected outbound was not Basic.
 if(cabin==='ECO-BASIC'&&(cellCode==='ECONOMY'||phase==='return'&&query.outboundFare!=='Economy Basic'))return family.filter(c=>c!=='ECO-BASIC');
 return family;
}

/** Whether a fare amount is a total ("From" starting price) rather than an exact leg price. */
export const unitedFareFrom=(query:UnitedSearchQuery,phase:UnitedPhase):boolean=>query.returnDate!==null&&phase==='outbound';

/** One fare group as the page reports it. */
export interface UnitedFareGroupFact {code:string;amount:number;from:boolean}

/** Products and prices of a complete panel, or fare-unrecognized. */
export function unitedPanelFares(input:{query:UnitedSearchQuery;phase:UnitedPhase;cabin:UnitedCabin;cellCode:string;groups:readonly UnitedFareGroupFact[]}):{state:'fares';fares:UnitedFare[]}|{state:'error';reason:'fare-unrecognized'} {
 const refuse={state:'error',reason:'fare-unrecognized'} as const;
 const expected=unitedExpectedFareCodes(input);
 const codes=input.groups.map(g=>g.code);
 if(!expected||codes.length!==expected.length||new Set(codes).size!==codes.length||codes.some(c=>!(expected as string[]).includes(c)))return refuse;
 const from=unitedFareFrom(input.query,input.phase);
 const fares:UnitedFare[]=[];
 for(const group of input.groups){
  if(!Number.isFinite(group.amount)||group.amount<0||group.amount>1000000||group.from!==from)return refuse;
  fares.push({product:unitedFareProduct(group.code)!,amount:group.amount,from});
 }
 return {state:'fares',fares};
}

/** Native targets for selecting one outbound fare. Economy Basic and First Base require their
 * acknowledgement first, then a fresh observation before selection. */
export function unitedFareSelection(product:UnitedProduct):{cabin:UnitedCabin;code:UnitedFareCode;acknowledge:boolean} {
 return {cabin:unitedProductCabin(product),code:unitedFareCode(product),acknowledge:product==='Economy Basic'||product==='First Base'};
}
