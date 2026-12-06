import { HotelError } from '../errors.js';

type Code=ConstructorParameters<typeof HotelError>[0];
/** A layered name error; its detail (the name, or the command to repeat) is part of the message, for a
 * person reading the text output. `subject` is the requested item itself, as data. */
export class LayerError extends HotelError {
 constructor(code:Code,readonly detail:string,subject?:HotelError['subject']){super(code);this.message=`${this.message} ${detail}`;if(subject)this.subject=subject;}
}
/** Exact after whitespace collapse and NFKC, case-insensitive. */
export const normalName=(name:string)=>name.normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase();
export interface Label {label:string;ambiguous:boolean}
/** The names to print and to select by: a name used more than once carries its page-given qualifier;
 * names that are still identical cannot be told apart and select nothing. */
export function labels(items:[name:string,qualifier:string|undefined][],join:(name:string,qualifier:string)=>string):Label[] {
 const counts=(names:string[])=>{const map=new Map<string,number>();for(const name of names)map.set(normalName(name),(map.get(normalName(name))??0)+1);return map;};
 const names=counts(items.map(([name])=>name));
 const printed=items.map(([name,qualifier])=>names.get(normalName(name))!>1&&qualifier?join(name,qualifier):name);
 const unique=counts(printed);
 return printed.map(label=>({label,ambiguous:unique.get(normalName(label))!>1}));
}
export const hotelLabels=(hotels:{name:string;location?:string}[])=>labels(hotels.map(hotel=>[hotel.name,hotel.location]),(name,location)=>`${name} — ${location}`);
export const roomLabels=(rooms:{name:string;description?:string}[])=>labels(rooms.map(room=>[room.name,room.description]),(name,description)=>`${name} — ${description}`);
export const rateLabels=(rates:{label:string;qualifier?:string}[])=>labels(rates.map(rate=>[rate.label,rate.qualifier]),(label,qualifier)=>`${label} [${qualifier}]`);
/** The item a name selects, by its printed label. `within` is what the name was looked up in (the hotel
 * of a room; the hotel and room of a rate): a failure carries it with the name as its `subject`, so the
 * same name under two hotels gives two different failures. */
export function resolve<T>(items:T[],printed:Label[],wanted:string,unknown:Code,where:string,within:{hotel?:string;room?:string}={}):{item:T;label:string} {
 const index=printed.findIndex(entry=>normalName(entry.label)===normalName(wanted));
 if(index<0)throw new LayerError(unknown,`"${wanted}" is not listed in ${where}.`,{...within,name:wanted});
 if(printed[index]!.ambiguous)throw new LayerError('NAME_AMBIGUOUS',`"${wanted}" in ${where} cannot be told apart.`,{...within,name:wanted});
 return {item:items[index]!,label:printed[index]!.label};
}
