import {bindingProvenance,establishAccountBinding,newAccountCandidate,readAccountBinding} from '../src/account-binding.js';
import type {ProfileStore} from '../src/profile.js';
export function fixtureAccount(store:ProfileStore,profile='fixture') {
  const dir=store.require('alaska',profile);
  establishAccountBinding(dir,'alaska',profile,newAccountCandidate(dir),'synthetic-'+profile,{passwordSubmitted:true,browserClosed:true});
  return ()=>bindingProvenance(readAccountBinding(dir,'alaska',profile)!);
}

// The saved-results stamp of a profile's Chrome extension binding, read from a
// test state folder; errors are mapped as every extension transport error is.
import {readAccountConnection,readAccountBinding as readChromeBinding} from '../src/browser-transport.js';
import {extensionBindingProvenance} from '../src/extension-binding.js';
import {mapExtensionTransport} from '../src/providers/extension-session.js';
export function chromeBindingStamp(source:'delta'|'united',stateRoot:string) {
  return {cacheProvenance:(directory:string,profile:string):string|undefined=>{
    try{
      const binding=readChromeBinding(directory,source,profile,readAccountConnection(directory,stateRoot));
      return binding?extensionBindingProvenance(binding):undefined;
    }catch(error){mapExtensionTransport(error);}
  }};
}

// A stand-in Alaska adapter part for tests of the generic setup and search
// services: its stamp is the managed-era binding alone, and it has no routes, so
// no device state folder is read.
export const managedAlaskaStamp={routeAdapters:undefined,cacheProvenance:(directory:string,profile:string):string|undefined=>{
  const binding=readAccountBinding(directory,'alaska',profile);return binding?bindingProvenance(binding):undefined;
}};
