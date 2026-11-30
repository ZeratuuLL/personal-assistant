import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import type {BrowserContext,Page} from 'playwright-core';
import {recoverManagedAccount} from '../src/account-recovery.js';
import {recoverySources} from '../src/recovery.js';
import type {RecoveryEvent} from '../src/outcome.js';

// LW-2 below the harness: the real Alaska recovery (account-recovery.ts and
// recovery.ts) runs against a browser double that shows a visible verification
// challenge. The test then cancels as the worker entry does on SIGTERM
// (cancelled flag set, current context closed) and observes the cleanup.
// No real browser, provider, credential or network is involved.

class ClosedError extends Error {constructor(){super('Target page, context or browser has been closed');}}

interface Log {actions:string[]; inputs:string[]}

class FakeLocator {
  constructor(private page:FakePage,private matches:()=>number,private label:string) {}
  filter(){return this;}
  nth(){return this;}
  async count(){this.page.assertOpen();return this.matches();}
  async fill(){this.page.assertOpen();this.page.log.inputs.push('fill:'+this.label);}
  async type(){this.page.assertOpen();this.page.log.inputs.push('type:'+this.label);}
  async press(){this.page.assertOpen();this.page.log.inputs.push('press:'+this.label);}
  async click(){this.page.assertOpen();this.page.log.inputs.push('click:'+this.label);}
  async getAttribute(){this.page.assertOpen();return null;}
  async evaluate(){this.page.assertOpen();this.page.log.inputs.push('evaluate:'+this.label);return false;}
  async elementHandle(){this.page.assertOpen();return null;}
  locator(){return new FakeLocator(this.page,()=>0,this.label+'>child');}
  getByRole(){return new FakeLocator(this.page,()=>0,this.label+'>role');}
  getByText(){return new FakeLocator(this.page,()=>0,this.label+'>text');}
}

class FakePage {
  closed=false; address='about:blank'; challengeReads=0; afterCancelReads=0;
  constructor(readonly log:Log,private state:{challenge:boolean;cancelled:()=>boolean}) {}
  assertOpen(){if(this.closed)throw new ClosedError();}
  isClosed(){return this.closed;}
  url(){return this.address;}
  on(){return this;}
  async goto(url:string){this.assertOpen();this.log.actions.push('goto');this.address=url;return {status:()=>200};}
  async bringToFront(){this.assertOpen();this.log.actions.push('bring-to-front');}
  async close(){this.closed=true;}
  locator(selector:string){
    return new FakeLocator(this,()=>{
      if(selector.includes('#capInput')){this.challengeReads++;if(this.state.cancelled())this.afterCancelReads++;return this.state.challenge?1:0;}
      return 0;
    },'locator:'+selector);
  }
  getByRole(){return new FakeLocator(this,()=>0,'role');}
  getByText(pattern:RegExp){return new FakeLocator(this,()=>this.state.challenge&&pattern.test('Verify your identity')?1:0,'text');}
}

class FakeContext {
  closed=false; closeCalls=0; readonly pages:FakePage[]=[];
  constructor(readonly visible:boolean,private log:Log,private state:{challenge:boolean;cancelled:()=>boolean}) {}
  setDefaultTimeout(){}
  async newPage(){if(this.closed)throw new ClosedError();const page=new FakePage(this.log,this.state);this.pages.push(page);return page;}
  async close(){this.closeCalls++;this.closed=true;for(const page of this.pages)page.closed=true;}
}

const scratchRoot=path.resolve(import.meta.dirname,'../../../.dev/credential-worker-tests');

test('LW-2: cancelling Alaska recovery during visible verification closes every page and context and types nothing',async()=>{
  fs.mkdirSync(scratchRoot,{recursive:true,mode:0o700});
  const directory=path.join(scratchRoot,'alaska-cancel-'+randomUUID());
  fs.mkdirSync(directory,{mode:0o700});
  try {
    const log:Log={actions:[],inputs:[]};
    let cancelled=false;
    const state={challenge:true,cancelled:()=>cancelled};
    const contexts:FakeContext[]=[];
    const hook:(string)[]=[];
    let current:BrowserContext|undefined;
    let prompts=0;
    let inputsAtCancel=-1;
    const events:RecoveryEvent[]=[];
    let promptSeen!:()=>void;
    const prompted=new Promise<void>(resolve=>{promptSeen=resolve;});
    const recovery=recoverManagedAccount(directory,'alaska','fixture',{username:'SYNTHETIC_USER',password:'SYNTHETIC_PASS'},{
      launch:async(_data,visible=false)=>{const context=new FakeContext(visible,log,state);contexts.push(context);return context as unknown as BrowserContext;},
      onVerificationReady:()=>{prompts++;promptSeen();},
      inspectIdentity:async(_page:Page)=>{log.actions.push('inspect-identity');return null;},
      config:recoverySources.alaska,
      cancelled:()=>cancelled,
      onContext:value=>{current=value;hook.push(value?'context-'+contexts.indexOf(value as unknown as FakeContext):'gone');},
      onEvent:event=>events.push(event),
    });

    // Recovery reaches its visible verification wait and reports the prompt.
    await prompted;
    assert.equal(prompts,1,'verification prompt reported once');
    assert.ok(events.includes('login-page-loaded')&&events.includes('verification-ready'),'real recovery recognised the challenge');
    assert.equal(contexts.length,2,'headless pass, then one visible relaunch');
    assert.deepEqual(contexts.map(c=>c.visible),[false,true]);
    assert.equal(contexts[0]!.closed,true,'headless context closed before the visible relaunch');
    const visible=contexts[1]!;
    assert.equal(current,visible as unknown as BrowserContext,'context hook points at the visible context');
    assert.equal(visible.closed,false,'visible browser open during the human step');

    // The step keeps waiting on the challenge: several more polls, no exit.
    const page=visible.pages[0]!;
    const readsAtPrompt=page.challengeReads;
    while(page.challengeReads<readsAtPrompt+3)await new Promise(resolve=>setTimeout(resolve,50));
    assert.equal(visible.closed,false,'still waiting after further polls');

    // Cancel as entry.ts does on a termination signal.
    inputsAtCancel=log.inputs.length;
    cancelled=true;
    void current?.close().catch(()=>{});

    const result=await recovery;
    assert.equal(result,'failed','cancelled recovery returns without success');
    for(const [index,context] of contexts.entries()){
      assert.equal(context.closed,true,`context ${index} closed`);
      for(const [p,owned] of context.pages.entries())assert.equal(owned.closed,true,`context ${index} page ${p} closed`);
    }
    assert.ok(visible.closeCalls>=1,'visible context closed');
    assert.deepEqual(hook,['context-0','gone','context-1','gone'],'context hook reports each context gone');
    assert.equal(current,undefined,'no context left for the entry to close');
    assert.equal(inputsAtCancel,0,'nothing typed or submitted before the cancellation');
    assert.deepEqual(log.inputs,[],'nothing typed or submitted after the cancellation');
    assert.ok(!log.actions.includes('inspect-identity'),'no identity read after cancellation');
    assert.equal(log.actions.filter(a=>a==='goto').length,2,'no further navigation after cancellation');
    assert.equal(prompts,1,'no new prompt after cancellation');
    assert.ok(!events.includes('password-submitted')&&!events.includes('identifier-submitted')&&!events.includes('account-bound'));
    assert.equal(fs.existsSync(path.join(directory,'.account-binding.json')),false,'no account binding written');
    // Nothing further happens once recovery has returned.
    const actionsAfter=log.actions.length,launches=contexts.length;
    await new Promise(resolve=>setTimeout(resolve,700));
    assert.equal(log.actions.length,actionsAfter);
    assert.equal(contexts.length,launches,'no relaunch after cancellation');
  } finally {fs.rmSync(directory,{recursive:true,force:true});}
});
