import {unitedPageActions, validUnitedPageInput, validUnitedPageResult,
  type UnitedPageAction, type UnitedPageInput, type UnitedPageResult} from '../../../flight-harness/src/providers/united/protocol.js';
import {validObservation} from '../../../flight-harness/src/providers/united/selection.js';
import type {UnitedObservation} from '../../../flight-harness/src/providers/united/observer.js';
import {define, maxPageResultBytes, neverSecret, observes, oneOf, phase, type Phase} from './guards.js';

// United search operations. Owned by the United search work; `page-operations.ts`
// places them after the Delta operations.

// The capture actions open a panel and then read it.
const unitedActs: Record<UnitedPageAction, boolean> = {
  state: false, 'read-details': false, 'read-fares': false,
  'show-all-results': true, 'open-details': true, 'open-fares': true, 'capture-details': true, 'capture-fares': true,
  'acknowledge-basic': true, select: true,
};
const unitedAction = oneOf(unitedPageActions);

export const unitedOperations = {
  // Each action takes exactly the native fields it uses. Panel captures carry
  // their bounded wait (1 ms to 10 s); there is no mode that disables it.
  'united-search-page': define<[UnitedPageAction, UnitedPageInput], UnitedPageResult>({
    world: 'ISOLATED', sources: ['united'], maxResultBytes: maxPageResultBytes,
    args: (value): value is [UnitedPageAction, UnitedPageInput] =>
      value.length === 2 && unitedAction(value[0]) && validUnitedPageInput(value[0], value[1]),
    // A panel reports only the fare groups it was asked to wait for.
    result: (value, args): value is UnitedPageResult => validUnitedPageResult(value) &&
      (value.state !== 'fares' || value.groups.every(group => args[1].groups?.includes(group.code) === true)),
    acts: args => unitedActs[args[0]], secret: neverSecret,
  }),
  // `install` answers whether the observer is in place (null off the results page).
  'united-flight-observer': define<['united', 'install' | 'read' | 'snapshot'] | ['united', 'install' | 'read' | 'snapshot', Phase], UnitedObservation | boolean | null>({
    world: 'MAIN', sources: ['united'], maxResultBytes: maxPageResultBytes,
    args: (value): value is ['united', 'install' | 'read' | 'snapshot'] | ['united', 'install' | 'read' | 'snapshot', Phase] =>
      (value.length === 2 || value.length === 3 && phase(value[2])) && value[0] === 'united' && oneOf(['install', 'read', 'snapshot'] as const)(value[1]),
    result: (value, args): value is UnitedObservation | boolean | null =>
      value === null || (args[1] === 'install' ? typeof value === 'boolean' : validObservation(value)),
    acts: observes, secret: neverSecret,
  }),
} as const;
