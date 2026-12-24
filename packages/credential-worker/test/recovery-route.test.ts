import assert from 'node:assert/strict';
import test from 'node:test';
import {parseRecoveryInstallation,parseRecoveryRoute, recoveryRouteArguments, validRecoveryRoute} from '../src/recovery-route.js';

test('joint selector strips only its complete exact pair before legacy route parsing',()=>{
  const id='a'.repeat(32),pair=['--installation','joint','--extension-id',id];
  for(const source of ['alaska','delta','united','ihg','hilton','marriott']){
    assert.deepEqual(parseRecoveryInstallation(source,[]),{target:{kind:'legacy'},args:[]});
    const selected=parseRecoveryInstallation(source,pair);
    assert.deepEqual(selected,{target:{kind:'joint',extensionId:id},args:[]});
    assert.ok(Object.isFrozen(selected.target));
    assert.deepEqual(parseRecoveryRoute(source,selected.args),source==='alaska'?{browser:'chrome',humanPolicy:'allow'}:undefined);
  }
  const routed=parseRecoveryInstallation('delta',['--browser','chrome',...pair,'--human-policy','after-password']);
  assert.deepEqual(parseRecoveryRoute('delta',routed.args),{browser:'chrome',humanPolicy:'after-password'});
  for(const args of [pair.slice(0,2),pair.slice(2),[...pair,...pair],['--installation','legacy','--extension-id',id],['--installation','joint','--extension-id','q'.repeat(32)],['--installation','joint','--extension-id',id+'\n']])
    assert.throws(()=>parseRecoveryInstallation('hilton',args));
  for(const source of ['hyatt','expedia','Hilton'])assert.throws(()=>parseRecoveryInstallation(source,pair));
  const unknown=parseRecoveryInstallation('hilton',[...pair,'--other','value']);
  assert.throws(()=>parseRecoveryRoute('hilton',unknown.args),'selector cannot discard unsupported route flags');
});

test('route flags preserve legacy calls and round-trip only supported explicit routes', () => {
  for (const source of ['delta', 'united', 'ihg', 'hilton']) {
    assert.equal(parseRecoveryRoute(source, []), undefined);
    assert.deepEqual(recoveryRouteArguments(source), []);
  }
  for (const [source, browser] of [['delta', 'chrome'], ['united', 'chrome']] as const) {
    for (const humanPolicy of ['allow', 'after-password'] as const) {
      const route = {browser, humanPolicy};
      assert.deepEqual(parseRecoveryRoute(source, recoveryRouteArguments(source, route)), route);
      assert.deepEqual(parseRecoveryRoute(source, ['--human-policy', humanPolicy, '--browser', browser]), route);
    }
  }
});

test('Alaska has one implied route, the everyday Chrome with hand-off allowed, and takes no flags', () => {
  const implied = {browser: 'chrome', humanPolicy: 'allow'};
  assert.deepEqual(parseRecoveryRoute('alaska', []), implied);
  assert.deepEqual(recoveryRouteArguments('alaska'), []);
  assert.deepEqual(recoveryRouteArguments('alaska', implied as never), []);
  assert.equal(validRecoveryRoute('alaska', implied), true);
  assert.equal(validRecoveryRoute('alaska', {browser: 'chrome', humanPolicy: 'after-password'}), false);
  assert.equal(validRecoveryRoute('alaska', {browser: 'webkit', humanPolicy: 'allow'}), false);
  assert.throws(() => recoveryRouteArguments('alaska', {browser: 'chrome', humanPolicy: 'after-password'}));
});

test('human-only is a Delta lane route that never crosses the native argv', () => {
  const route = {browser: 'chrome', humanPolicy: 'human-only'} as const;
  assert.equal(validRecoveryRoute('delta', route), true);
  for (const source of ['united', 'alaska']) assert.equal(validRecoveryRoute(source, route), false);
  // The accessor and the installed worker never receive it: neither side of the argv accepts it.
  assert.throws(() => recoveryRouteArguments('delta', route), /invalid-recovery-route/);
  assert.throws(() => parseRecoveryRoute('delta', ['--browser', 'chrome', '--human-policy', 'human-only']), /invalid-recovery-route/);
});
