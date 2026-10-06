import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {buildSync} from 'esbuild';
import {JSDOM} from 'jsdom';
import {hiltonHomeURL} from '../src/hotel/tabs.js';
const classified=(control:string,menu='none')=>({state:'classified',control,menu});

test('the page function serializes alone',()=>{
 const built=buildSync({entryPoints:[fileURLToPath(new URL('../src/hotel/hilton-prepare-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',globalName:'probe',logLevel:'silent'}),context=vm.createContext({});
 vm.runInContext(built.outputFiles[0]!.text,context);assert.doesNotMatch(vm.runInContext('probe.hiltonSignOutPage.toString()',context) as string,/__name|__async|probe\.|import/);
});
