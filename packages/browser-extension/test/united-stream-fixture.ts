export function unitedStreamEvents(back=false,basic=true):Record<string,unknown>[] {
 const origin=back?'SFO':'SEA',destination=back?'SEA':'SFO',date=back?'2026-11-11':'2026-11-09';
 const flights=back?[['2279','16:17','18:33',136,237],['2163','17:31','19:48',137,247]]:[['677','17:23','19:38',135,157],['1334','19:35','21:50',135,147],['5402','20:18','22:43',145,127]];
 const families=['ECO-BASIC','ECONOMY','ECONOMY-UNRESTRICTED','ECONOMY-MERCH-EPLUS','ECONOMY-UNRESTRICTED-MERCH-EPLUS','MIN-BUSINESS-OR-FIRST','MIN-BUSINESS-OR-FIRST-UNRESTRICTED'];
 return [{type:'meta',status:'success',origin,destination,departDate:date,tripNumber:back?2:1,tripSummary:[{origin:'SEA',destination:'SFO',departDate:'2026-11-09'},{origin:'SFO',destination:'SEA',departDate:'2026-11-11'}],cartId:'PRIVATE_SENTINEL'},
  {type:'farefamilies',farefamilies:families.map(name=>({name}))},
  ...['columns','filters','cartInfo','airports','carriers','equipments','cabinCodes','flags','teasers','specialPricingInfo'].map(type=>({type,payload:{private:'PRIVATE_SENTINEL'}})),
  ...flights.map(([number,departure,arrival,minutes,base])=>{
   const product=(family:string,index:number)=>({fareFamily:family,isNestedHidden:back&&!basic&&family==='ECO-BASIC',cabinGroupId:7,prices:[{pricingType:'Fare',currency:'USD',amount:Number(base)+index*80-17,amountAllPax:'PRIVATE_SENTINEL'},{pricingType:'Fee',amount:5},{pricingType:'Tax',currency:null,amount:12}],nestedProducts:[] as unknown[],hash:'PRIVATE_SENTINEL'});
   const products=families.map(product);products[0]!.nestedProducts=products.slice(1,3);products[3]!.nestedProducts=[products[4]!];products[5]!.nestedProducts=[products[6]!];
   for(const product of products)if(!product.nestedProducts.length)Reflect.deleteProperty(product,'nestedProducts');
   return {type:'flightOption',flight:{origin,destination,flightNumber:number,marketingCarrier:'UA',operatingCarrierDescription:'United Airlines',departDateTime:date+' '+departure,destinationDateTime:date+' '+arrival,orgTimezoneOffset:-8,destTimezoneOffset:-8,travelMinutes:minutes,travelMinutesTotal:minutes,connections:[],products:[products[0],products[3],products[5]],private:'PRIVATE_SENTINEL'}};
  }),{type:'progress',category:'nonstop',status:'Completed'},{type:'progress',category:'stops',status:'Completed'}];
}
export function unitedStreamWire(back=false,basic=true):string {
 const events=unitedStreamEvents(back,basic);
 return 'event: message\ndata: '+JSON.stringify(events[0])+'\n\ndata: '+JSON.stringify(events.slice(1,3))+'\n\ndata: '+JSON.stringify({items:events.slice(3)})+'\n\n';
}
