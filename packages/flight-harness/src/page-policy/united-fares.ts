// Local United fare interpretation. The page reports bounded native facts
// (cell codes and availability, fare-group codes, amounts and the "From"
// marker); every product name, family expectation, price-scope rule and
// unsupported-product decision lives here. Pure: no DOM, timers or I/O.
import {unitedProducts,unitedProductCabin,unitedCabins,type UnitedCabin,type UnitedColumn,type UnitedFare,type UnitedFareCode,type UnitedProduct,type UnitedSearchQuery} from '../providers/united/protocol.js';

export type {UnitedFareCode};
export type UnitedPhase='outbound'|'return';

/** The default panel allowance for both the page timer and the local race. */
export const unitedPanelWaitMs=5000;

const products=Object.keys(unitedProducts) as UnitedProduct[];
const productByCode=new Map<string,UnitedProduct>(products.map(p=>[unitedProducts[p],p]));
const families=new Map<UnitedCabin,UnitedFareCode[]>(unitedCabins.map(c=>[c,products.filter(p=>unitedProductCabin(p)===c).map(p=>unitedProducts[p])]));
// Observed result-cell codes that name a supported cabin under another code.
const cellAliases:Record<string,UnitedCabin>={'ECONOMY':'ECO-BASIC','MIN-BUSINESS-OR-FIRST-UNRESTRICTED':'MIN-BUSINESS-OR-FIRST'};
// Observed cell that is tolerated only while the page proves it not available.
const unavailableOnlyCell='ECO-PREMIUM-BASIC';
// Observed business-or-first Basic column. It has no supported exact product, so
// it is tolerated only by a capture that excludes First.
const firstExcludedCell='MIN-BUSINESS-OR-FIRST-BASIC';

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

/** Selectable cabins of one result row in page order, or an unsupported-products refusal.
 * firstExcluded: the validated capture scope has tiers and First is not among them. */
export function unitedRowCabins(cells:readonly UnitedCellFact[],firstExcluded=false):{state:'cabins';cabins:UnitedCabin[]}|{state:'error';reason:'unsupported-products'} {
 const refuse={state:'error',reason:'unsupported-products'} as const;
 // Shape, duplicates and unknown codes are checked before anything is excluded.
 // The excluded First Basic column still conflicts with any other First column.
 const named=cells.map(c=>firstExcluded&&c.code===firstExcludedCell?'MIN-BUSINESS-OR-FIRST':unitedCellCabin(c.code)??c.code);
 if(new Set(named).size!==named.length)return refuse;
 const cabins:UnitedCabin[]=[];let excludedInventory=false;
 for(const cell of cells){
  const cabin=unitedCellCabin(cell.code);
  const excluded=firstExcluded&&cell.code===firstExcludedCell;
  if(!cabin&&cell.code!==unavailableOnlyCell&&!excluded||cell.state==='malformed')return refuse;
  if(excluded){excludedInventory||=cell.state==='available';continue;}
  if(cell.state==='not-available')continue;
  if(!cabin)return refuse;
  cabins.push(cabin);
 }
 // A valid row whose only inventory is excluded First contributes no candidate;
 // the caller skips cabins outside the capture scope.
 return cabins.length||excludedInventory?{state:'cabins',cabins}:refuse;
}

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
 const family=[...unitedFamily(cabin)];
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

/** Native targets for selecting one outbound fare. Basic requires its
 * acknowledgement first, then a fresh observation before selection. */
export function unitedFareSelection(product:UnitedProduct):{cabin:UnitedCabin;code:UnitedFareCode;acknowledge:boolean} {
 return {cabin:unitedProductCabin(product),code:unitedFareCode(product),acknowledge:product==='Economy Basic'};
}
