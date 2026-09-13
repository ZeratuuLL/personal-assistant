import {bindingProvenance,establishAccountBinding,newAccountCandidate,readAccountBinding} from '../src/account-binding.js';
import type {ProfileStore} from '../src/profile.js';
export function fixtureAccount(store:ProfileStore,profile='fixture') {
  const dir=store.require('alaska',profile);
  establishAccountBinding(dir,'alaska',profile,newAccountCandidate(dir),'synthetic-'+profile,{passwordSubmitted:true,browserClosed:true});
  return ()=>bindingProvenance(readAccountBinding(dir,'alaska',profile)!);
}
