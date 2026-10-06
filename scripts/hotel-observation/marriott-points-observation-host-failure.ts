// Developer-only terminal latch. A failed active observation gets one cleanup
// grace; a late successful frame can acknowledge cleanup but never erase failure.
export function pointsObservationFailure(options:{active:()=>boolean;cancel:()=>void;reject:(error:Error)=>void}) {
 let failure:Error|undefined,timer:ReturnType<typeof setTimeout>|undefined,settled=false;
 const finish=()=>{if(settled||!failure)return;settled=true;clearTimeout(timer);options.reject(failure);};
 return {
  get failing(){return failure!==undefined;},
  fail(reason:string){
   if(settled||failure)return;
   failure=new Error(reason);
   if(!options.active()){finish();return;}
   timer=setTimeout(finish,10000);
   try{options.cancel();}catch{/* A broken channel cannot acknowledge cleanup. */}
  },
  acknowledge(cleanupComplete:boolean){
   if(!failure)return false;
   if(cleanupComplete)finish();
   return true;
  },
  dispose(){settled=true;clearTimeout(timer);},
 };
}
