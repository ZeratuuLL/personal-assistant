import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../../../',import.meta.url));
const base=['--source','hyatt','--profile','unused','--connection-source','hilton','--connection-profile','unused'];
test('developer comparison CLI rejects invalid combinations before device access',()=>{
 for(const args of [
  ['--source','marriott',...base.slice(2),'--active-tab-check'],
  [...base,'--active-tab-check','--active-tab-check'],
  [...base,'--profile','duplicate'],
  ['--source','hyatt','--active-tab-check'],
  [...base,'--active-tab-check=false'],
  [...base,'--active-tab-check','--url','https://example.com/'],
 ]){
  const result=spawnSync(process.execPath,['--import','tsx','scripts/hotel-observation/entry.mts',...args],{cwd:root,encoding:'utf8',timeout:10000,env:{...process.env,HOTEL_DEV_OBSERVATION:'1'}});
  assert.ifError(result.error);assert.equal(result.status,1);assert.equal(result.stdout,'');
  assert.match(result.stderr,/^(INVALID_SEARCH|HOTEL_DISCOVERY_FAILED):/);
  assert.doesNotMatch(result.stderr,/LOCAL_ACCESS|SETUP_REQUIRED|Keychain|password/);
 }
});

const marriott=['--source','marriott',...base.slice(2)];
test('developer existing-tab CLI rejects malformed and incompatible inputs before device access',()=>{
 const badIds=['0','-1','1.2','1e2','01','+1',' 1','1 ','2147483648','99999999999','NaN','Infinity',''];
 const cases=[...badIds.map(tabId=>[...marriott,'--tab-id',tabId]),
  [...base,'--tab-id','17'],
  [...marriott,'--tab-id','17','--tab-id','18'],
  [...marriott,'--tab-id','17','--active-tab-check'],
  ['--source','marriott','--tab-id','17'],
  [...marriott,'--tab-id'],
  [...marriott,'--tab-id','17','--url','https://example.com/'],
 ];
 for(const args of cases){
  const result=spawnSync(process.execPath,['--import','tsx','scripts/hotel-observation/entry.mts',...args],{cwd:root,encoding:'utf8',timeout:10000,env:{...process.env,HOTEL_DEV_OBSERVATION:'1'}});
  assert.ifError(result.error);assert.equal(result.status,1,args.join(' '));assert.equal(result.stdout,'');
  assert.match(result.stderr,/^(INVALID_SEARCH|HOTEL_DISCOVERY_FAILED):/);
  assert.doesNotMatch(result.stderr,/LOCAL_ACCESS|SETUP_REQUIRED|Keychain|password/);
 }
});
test('existing-tab wrapper validates bad mode options before session or host access',async()=>{
 const {discoverHotelEntry}=await import('../src/hotel-discovery.js');
 const previous=process.env.HOTEL_DEV_OBSERVATION;process.env.HOTEL_DEV_OBSERVATION='1';
 try{
  let accessed=false;
  const sessions=new Proxy({}, {get(){accessed=true;throw new Error('unexpected session access');}});
  const hostFactory=async()=>{accessed=true;throw new Error('unexpected host access');};
  for(const existingTabId of [0,-1,1.5,2147483648,NaN,Infinity,'17',null]){
   await assert.rejects(discoverHotelEntry('marriott','fixture',{source:'hilton',profile:'fixture'},{existingTabId,sessions,hostFactory} as never),error=>error instanceof Error&&'code' in error&&error.code==='INVALID_SEARCH');
  }
  for(const [source,options] of [['hyatt',{existingTabId:17}],['marriott',{existingTabId:17,activeTabCheck:true}]] as const){
   await assert.rejects(discoverHotelEntry(source,'fixture',{source:'hilton',profile:'fixture'},{...options,sessions,hostFactory} as never),error=>error instanceof Error&&'code' in error&&error.code==='INVALID_SEARCH');
  }
  assert.equal(accessed,false);
 }finally{if(previous===undefined)delete process.env.HOTEL_DEV_OBSERVATION;else process.env.HOTEL_DEV_OBSERVATION=previous;}
});
