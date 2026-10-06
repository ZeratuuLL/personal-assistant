import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {transform} from 'esbuild';
import {validIhgStateSummary} from './ihg-state-page.js';
const compiled=await transform(fs.readFileSync(new URL('./ihg-state-page.ts',import.meta.url),'utf8'),{loader:'ts',format:'cjs',target:'chrome120'});
const scope=vm.createContext({exports:{},module:{exports:{}}});vm.runInContext(compiled.code,scope);
const source=vm.runInContext('module.exports.ihgEmbeddedState.toString()',scope) as string;
const href='https://www.ihg.com/hotels/us/en/reservation';
function run(values:string[],mode='ready'){
 const window={top:null as unknown};window.top=window;
 const document={readyState:mode==='loading'?'loading':'complete',querySelectorAll:(selector:string)=>{assert.equal(selector,'script[type="application/json"]');return values.map(textContent=>({textContent}));}};
 const location={origin:mode==='wrong-origin'?'https://example.invalid':'https://www.ihg.com',href};
 if(mode==='frame')window.top={};
 const context=vm.createContext({window,document,location,href});const result=vm.runInContext('('+source+')(href)',context);
 const normalized=JSON.parse(JSON.stringify(result));assert.ok(validIhgStateSummary(normalized));return normalized;
}
test('serialized embedded state reader exports only bounded shape counts, never private fields',()=>{
 const result=run([JSON.stringify({private:'SECRET',data:{startDate:'2026-11-23',endDate:'2026-11-26',hotels:[{productDefinitions:[{rate:123,password:'SECRET'}]}],hotelInfo:[{hotelCode:'MIAMM',profile:{name:'SECRET'}}]}})]);
 assert.deepEqual(result,{state:'ready',candidates:1,parsed:1,oversize:0,malformed:0,truncated:false,offerShapes:1,infoShapes:1,roomShapes:1});
 assert.doesNotMatch(JSON.stringify(result),/SECRET|123|MIAMM|password|2026/);
});
test('document guards prevent all state inspection before trust and readiness',()=>{
 for(const mode of ['wrong-origin','frame','loading']){const result=run(['PRIVATE'],mode);assert.equal(result.state,mode==='loading'?'loading':'untrusted');assert.equal(result.candidates,0);assert.equal(result.parsed,0);}
});
test('embedded script byte, count, width and depth bounds are explicit',()=>{
 const result=run(['{bad', 'x'.repeat(2*1024*1024+1),...Array(20).fill('{}')]);assert.equal(result.candidates,16);assert.equal(result.malformed,1);assert.equal(result.oversize,1);assert.equal(result.parsed,14);assert.equal(result.truncated,true);
 assert.equal(run([JSON.stringify(Array(1001).fill({}))]).truncated,true);
 let deep:unknown={};for(let i=0;i<14;i++)deep={next:deep};assert.equal(run([JSON.stringify(deep)]).truncated,true);
});
test('untrusted summary fields and type coercion are rejected',()=>{
 const valid=run([]);for(const extra of [{state:['ready']},{raw:'PRIVATE'},{candidates:-1},{parsed:1.1},{offerShapes:160001},{truncated:1}])assert.equal(validIhgStateSummary({...valid,...extra}),false);
});
