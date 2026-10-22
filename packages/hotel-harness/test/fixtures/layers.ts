import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import { runLayer } from '../../src/layers/dispatch.js';
import type { HotelInfoResult,HotelInfoSource } from '../../src/layers/hotel-info.js';
import type { HotelPageRead,LayerReader,RoomPageRead,SearchHotel,SearchPage } from '../../src/layers/reader.js';
import type { HotelEntry,LayerArgs,LayerQuery,RoomEntry } from '../../src/layers/request.js';
import { HotelError } from '../../src/errors.js';
import { Sessions } from '../../src/session.js';

const denied=async():Promise<never>=>{throw new HotelError('ACCESS_DENIED');};

export const layerQuery:LayerQuery={destination:'Synthetic City',checkIn:'2099-11-23',checkOut:'2099-11-26',adults:2,currency:'USD',payments:['cash','points']};
const listed={amount:'$100',unit:'per night',taxes:'excluding taxes',label:'as listed' as const};
export const card=(name:string,location?:string):SearchHotel=>({name,location,price:listed,ref:{code:name}});
export const hotelPage=(rooms:string[]):HotelPageRead=>({status:'read',address:'1 Main St',amenities:['Pool'],information:{text:'Parking $20 per night.',capturedAt:'2099-01-01T00:00:00.000Z'},rooms:rooms.map(name=>({name,ref:{room:name}}))});
export const roomPage=(rates:{label:string;qualifier?:string}[]):RoomPageRead=>({status:'read',summary:'One rate.',features:[],rates:rates.map(rate=>({...rate,amount:listed})),verified:[]});

/** A synthetic provider: each read records its input and returns what the test set. */
export function layerFixture(t:TestContext){
 // Synthetic state in the checkout's ignored .dev folder.
 const root=path.resolve(import.meta.dirname,'../../../../.dev',`layered-test-${randomUUID()}`);fs.mkdirSync(root,{recursive:true});t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 let clock=Date.parse('2099-01-01T00:00:00.000Z');
 const sessions=new Sessions(root),calls:{command:string;input:any}[]=[];
 const pages={search:{hotels:[card('Alpha'),card('Beta')],coverage:'2 of 2 cards read.'} as SearchPage,open:(hotels:SearchHotel[])=>hotels.map(()=>hotelPage(['King'])),rooms:(count:number)=>Array.from({length:count},()=>roomPage([{label:'Flexible'}])),readMinutes:0,fail:undefined as Error|undefined,
  extract:async(source:HotelInfoSource):Promise<HotelInfoResult>=>({status:'ok',text:'Extracted: '+source.text,capturedAt:source.capturedAt})};
 const read=async<T>(command:string,input:any,result:()=>T):Promise<T>=>{calls.push({command,input});clock+=pages.readMinutes*60000;if(pages.fail)throw pages.fail;return result();};
 const reader:LayerReader={
  search:(input)=>read('search',input,()=>structuredClone(pages.search)),
  open:(input)=>read('open',input,()=>pages.open(input.hotels)),
  rooms:(input)=>read('rooms',input,()=>pages.rooms(input.rooms.length)),
  points:(input)=>read('points',input,()=>({program:'Synthetic Rewards',balance:'1,000 points'})),
 };
 // Every other provider is refused by its site.
 const refused:LayerReader={search:denied,open:denied,rooms:denied,points:denied};
 const targets=[{source:'ihg' as const,profile:'synthetic'}];
 const run=(args:Partial<LayerArgs>&{command:LayerArgs['command']})=>runLayer({targets,queries:[layerQuery],...args},{sessions,readers:source=>source==='ihg'?reader:refused,now:()=>clock,extract:source=>pages.extract(source)});
 return {sessions,calls,pages,run,
  advance:(minutes:number)=>{clock+=minutes*60000;},
  search:(extra:Partial<LayerArgs>={})=>run({command:'search',...extra}),
  open:(hotels:string[],extra:Partial<LayerArgs>={})=>run({command:'open',hotels:hotels.map(hotel=>({source:'ihg',hotel}) as HotelEntry),...extra}),
  rooms:(rooms:Omit<RoomEntry,'source'>[],extra:Partial<LayerArgs>={})=>run({command:'rooms',rooms:rooms.map(room=>({source:'ihg',...room})),...extra}),
 };
}
