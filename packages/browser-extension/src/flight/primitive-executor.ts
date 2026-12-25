// The production flight lane executor: G0's `createPrimitiveExecutor`, one per lane
// per authenticated session (flight/lanes.ts constructs it after the policy is
// accepted). Its credential suppression is durable: a key is recorded in
// chrome.storage.local before any credential dispatch and survives worker restarts.
import type {ChromeApi} from '../chrome/api.js';
import {tabScopes} from '../chrome/tab-scope.js';
import {createPrimitiveExecutor, type LeaseStore, type PrimitiveChrome} from '../primitives/executor.js';
import type {SuppressionStore} from '../primitives/credential.js';
import type {LaneExecutorFactory} from './lanes.js';

export const flightSuppressionKey = 'flightPrimitiveSuppressionV1';

export function storageSuppression(storage: ChromeApi['storage']['local'], key = flightSuppressionKey): SuppressionStore {
  const keys = async (): Promise<string[]> => { const value = (await storage.get(key))[key]; return Array.isArray(value) ? value.filter((k): k is string => typeof k === 'string') : []; };
  return {
    has: async entry => (await keys()).includes(entry),
    add: async entry => { const known = await keys(); if (!known.includes(entry)) await storage.set({[key]: [...known, entry]}); },
  };
}

/** Flights never hand a tab from one lease to another: every retain and adopt is refused. */
export const flightLeases: LeaseStore = {
  retain: async () => ({refused: 'flights-transfer-nothing'}),
  adopt: async () => ({refused: 'flights-transfer-nothing'}),
};

/** The executor's view of Chrome. `onReplaced` is the shared hub event (chrome/events.ts),
 * so a prerendered or cached page that takes over an owned tab rebinds it. */
export function lanePrimitiveChrome(chrome: ChromeApi): PrimitiveChrome {
  const tabs = chrome.tabs;
  return {
    tabs: {
      create: options => tabs.create(options), update: (id, options) => tabs.update(id, options), get: id => tabs.get(id), remove: id => tabs.remove(id),
      onUpdated: tabs.onUpdated as PrimitiveChrome['tabs']['onUpdated'], onRemoved: tabs.onRemoved as PrimitiveChrome['tabs']['onRemoved'], onActivated: tabs.onActivated,
      onReplaced: tabs.onReplaced, onCreated: tabs.onCreated as PrimitiveChrome['tabs']['onCreated'],
    },
    windows: chrome.windows as unknown as PrimitiveChrome['windows'],
    scripting: chrome.scripting as unknown as PrimitiveChrome['scripting'],
    debugger: chrome.debugger,
  };
}

export function flightPrimitiveExecutor(suppression?: SuppressionStore): LaneExecutorFactory {
  return options => {
    const executor = createPrimitiveExecutor({chrome: lanePrimitiveChrome(options.chrome), session: options.session, policy: options.policy, leases: flightLeases,
      suppression: suppression ?? storageSuppression(options.chrome.storage.local), maxReplyBytes: options.maxReplyBytes, emit: options.emit,
      openTab: tabScopes(options.chrome).placement(options.session.lane, placed => options.emit({type: 'admission', event: {type: 'placement', ...placed, at: Date.now()}}))});
    return {handle: frame => executor.execute(frame), fillPrepared: request => executor.fillPrepared(request), dispose: () => executor.dispose()};
  };
}
