import type {FlightOption,FlightSegment,Fare} from '../types.js';
import {FlightError} from '../errors.js';
export const civilMinutes=(date:string,time:string)=>Date.parse(`${date}T${time}:00Z`)/60000;
export const civilStamp=(n:number)=>new Date(n*60000).toISOString().slice(0,19);
export interface CivilSegment {
 origin:string;destination:string;departureDate:string;arrivalDate:string;
 departureTime:string;arrivalTime:string;durationMinutes:number;
 connectionMinutes:number|null;flightNumber:string;operatingAirline:string|null;
}
interface CivilRow {origin:string;destination:string;departureTime:string;arrivalTime:string;arrivalDate:string;durationMinutes:number;stops:number}
// UTC syntax is used only for calendar arithmetic. Elapsed travel time always
// comes from the provider; local airport timestamps leave this module offsetless.
export function normalizeAirportLocalLeg(row:CivilRow,segments:CivilSegment[],date:string,origin:string,destination:string,fares:Fare[]):FlightOption {
 const fail=():never=>{throw new FlightError('UNEXPECTED_RESPONSE');};
 if(row.origin!==origin||row.destination!==destination||segments.length!==row.stops+1)fail();
 const normalized:FlightSegment[]=[],layovers:number[]=[];
 let elapsed=0,previousArrival:number|undefined;
 for(const [index,s] of segments.entries()){
  const departure=civilMinutes(s.departureDate,s.departureTime),arrival=civilMinutes(s.arrivalDate,s.arrivalTime);
  if(!Number.isFinite(departure)||!Number.isFinite(arrival))fail();
  if(index===0){if(s.connectionMinutes!==null||s.origin!==origin||s.departureDate!==date||s.departureTime!==row.departureTime)fail();}
  else{
   if(s.connectionMinutes===null||previousArrival===undefined||normalized[index-1]!.destination!==s.origin||previousArrival+s.connectionMinutes!==departure)fail();
   layovers.push(s.connectionMinutes!);elapsed+=s.connectionMinutes!;
  }
  if(Math.abs(arrival-civilMinutes(date,'00:00'))>7*1440||Math.abs(departure-civilMinutes(date,'00:00'))>7*1440)fail();
  elapsed+=s.durationMinutes;previousArrival=arrival;
  normalized.push({marketingAirline:s.flightNumber.slice(0,2),flightNumber:s.flightNumber,origin:s.origin,destination:s.destination,departure:civilStamp(departure),arrival:civilStamp(arrival),...(s.operatingAirline?{operatingAirline:s.operatingAirline}:{})});
 }
 const last=normalized.at(-1);if(!last||elapsed!==row.durationMinutes||last.destination!==destination||last.arrival!==`${row.arrivalDate}T${row.arrivalTime}:00`)fail();
 return {timeBasis:'airport-local',segments:normalized,layoverMinutes:layovers,durationMinutes:elapsed,duration:`${Math.floor(elapsed/60)}h ${elapsed%60}m`,stops:row.stops,fares};
}
