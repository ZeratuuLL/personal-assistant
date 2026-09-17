import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {buildSync} from 'esbuild';
import {fileURLToPath} from 'node:url';
const bundle=buildSync({entryPoints:[fileURLToPath(new URL('../src/hotel/hyatt-native-result-document.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',globalName:'exports',keepNames:false,logLevel:'silent'});
const compiled=vm.createContext({});vm.runInContext(bundle.outputFiles[0]!.text,compiled);
const serialized=vm.runInContext('exports.hyattNativeResultDocument.toString()',compiled) as string;
assert.doesNotMatch(serialized,/__name|exports\./);
const href='https://www.hyatt.com/search/hotels/en-US/Miami,%20FL,%20USA?x=public#actual';
function read(actual=href,expected=href,state='interactive'){
 const readonly=(target:Record<string,string>)=>new Proxy(target,{set(){throw Error('Unexpected mutation');},get(object,key){if(!(key in object))throw Error('Unexpected page read '+String(key));return object[key as string];}});
 const context=vm.createContext({URL,location:readonly({href:actual}),document:readonly({readyState:state}),expected});
 return vm.runInContext('('+serialized+')(expected)',context);
}
test('serialized result readiness accepts exact committed interactive/complete document and exports only state',()=>{
 assert.equal(read(),'ready');assert.equal(read(href,href,'complete'),'ready');assert.equal(read(href,href,'loading'),'loading');
});
test('serialized result readiness rejects wrong origin, userinfo and exact full-href disagreements',()=>{
 for(const actual of ['http://www.hyatt.com/',href.replace('www.hyatt.com','other.hyatt.com'),href.replace('https://','https://user:secret@'),href+'changed',href.replace('?x=public','#other'),href.replace('#actual','#other'),'not a URL'])assert.equal(read(actual),'untrusted',actual);
 assert.equal(read(href,href.replace('?x=public','?x=changed')),'untrusted');assert.equal(read(href,href.replace('#actual','#changed')),'untrusted');
});
