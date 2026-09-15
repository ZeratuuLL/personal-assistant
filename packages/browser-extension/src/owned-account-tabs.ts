import type {TabsApi} from './account-tabs.js';

// Retain one wrapper for the whole routed request, including failed opens and
// cancellation. It observes acknowledgments; it never retries a browser action.
export function trackOwnedAccountTabs(api:TabsApi):TabsApi & {cleanupComplete():boolean} {
 const owned=new Map<number,object>();
 let pendingCreates=0,unknownCreation=false;
 return {
  permissions:api.permissions,
  windows:api.windows,
  scripting:api.scripting,
  tabs:{
   onUpdated:api.tabs.onUpdated,
   create:async options=>{
    // Even a rejected create can have created a tab before its reply was lost.
    pendingCreates++;
    try {
     const tab=await api.tabs.create(options);
     const id=tab?.id;
     if(!tab||typeof tab!=='object'||Array.isArray(tab)||typeof id!=='number'||!Number.isSafeInteger(id)||id<0)unknownCreation=true;
     else {
      // A repeated live ID cannot account for two distinct create dispatches.
      if(owned.has(id))unknownCreation=true;
      owned.set(id,{});
     }
     return tab;
    }catch(error){unknownCreation=true;throw error;}
    finally{pendingCreates--;}
   },
   update:(id,options)=>api.tabs.update(id,options),
   get:id=>api.tabs.get(id),
   remove:async id=>{
    const creation=owned.get(id);
    await api.tabs.remove(id);
    // Only this supplied API's fulfilled removal proves cleanup. A lookup
    // failure cannot remove ownership, even when AccountTab.close tolerates it.
    // Do not clear a later creation whose ID happens to have been reused.
    if(creation&&owned.get(id)===creation)owned.delete(id);
    // A repeated close after an acknowledged removal preserves that evidence.
   },
  },
  cleanupComplete:()=>pendingCreates===0&&!unknownCreation&&owned.size===0,
 };
}
