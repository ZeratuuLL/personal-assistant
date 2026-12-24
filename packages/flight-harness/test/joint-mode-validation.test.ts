import './isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {main} from '../src/cli.js';
import {exitCodes} from '../src/errors.js';

// Observed live (C1): a United points search on the joint installation returned
// ACCOUNT_BINDING_INVALID from admission instead of its own unsupported reason.
const day=(ahead:number)=>new Date(Date.now()+ahead*86400000).toISOString().slice(0,10);
test('a joint-installation points search reports its unsupported mode before any account admission',async()=>{
 for(const source of ['united','delta']){
  const output:string[]=[],log=console.log,error=console.error;console.log=(...v)=>output.push(v.join(' '));console.error=(...v)=>output.push(v.join(' '));
  let searched=false,code:number;
  try{code=await main(['search','--source',source,'--profile','fixture','--origin','SEA','--destination','SFO','--depart',day(30),'--points',
   '--installation','joint','--extension-id','a'.repeat(32)],async()=>{searched=true;throw new Error('unreachable');});}
  finally{console.log=log;console.error=error;}
  assert.equal(code,exitCodes.UNSUPPORTED_SEARCH,output.join('\n'));assert.equal(searched,false);
 }
});
