import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {buildSync} from 'esbuild';
import {JSDOM} from 'jsdom';
import {ihgHomeURL} from '../src/hotel/ihg-account-page.js';
const modes=['inspect','expand','click'] as const;
const inspected=(control:string,menu='none',hiddenReason:string|null=null)=>({state:'inspected',control,menu,hiddenReason});

test('the page function serializes alone',()=>{
 const built=buildSync({entryPoints:[fileURLToPath(new URL('../src/hotel/ihg-prepare-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',globalName:'probe',logLevel:'silent'}),context=vm.createContext({});
 vm.runInContext(built.outputFiles[0]!.text,context);assert.doesNotMatch(vm.runInContext('probe.ihgSignOutPage.toString()',context) as string,/__name|__async|probe\.|import/);
});

// The synthetic site opens its menu itself when the expander is clicked.
const menu=(expander:string,extra='')=>`<header>${expander}<ul id="m" role="menu" aria-labelledby="b" hidden><li><button data-k="out">Sign out</button></li></ul>${extra}</header>`;
const opens=(delay=0)=>(document:Document)=>{document.getElementById('b')?.addEventListener('click',()=>setTimeout(()=>{document.getElementById('m')!.hidden=false;document.getElementById('b')!.setAttribute('aria-expanded','true');},delay));};

// v3 inspect-only topology: finite and value-free, never a click or an action-path change.
const none={ariaControls:'none',ariaOwns:'none',menuLabelledby:'none',details:'none',sibling:'none'};

// v4 developer structure: real fixed hooks, public vocabulary labels and
// base-only CSS evidence; never text, href, values or dynamic tokens.
const structured='<style>.site-header .acct:hover > .acct-menu{display:block} .acct:focus-within .acct-menu{visibility:visible;opacity:1} .other:hover{color:red}</style>'+
 '<header class="site-header" data-testid="global-header"><nav class="primary"><a href="/hotels/us/en/PRIVATE-path" class="logo">PRIVATE Brand Home</a></nav>'+
 '<div class="acct user-12345678" id="acct-root"><button class="acct-toggle" aria-haspopup="menu" aria-expanded="false" aria-controls="m1 PRIVATE@x.com">Account</button>'+
 '<span class="greeting">Hi PRIVATE Jane, 98765 points</span><input value="PRIVATE-value">'+
 '<div class="acct-menu" style="display:none"><ul><li><button style="display:none" class="signout-btn 3f2a9c1e-77aa">Sign out</button></li></ul></div></div></header>';
