import {exactKeys} from '../../../browser-extension/src/protocol.js';
import {validDeltaCapture, validDeltaQuery, type DeltaOffersCapture, type DeltaSearchQuery} from '../../../flight-harness/src/providers/delta/search-protocol.js';
import {deltaFormCommandActs, validDeltaFormCommand, validDeltaFormResult,
  type DeltaFormActResult, type DeltaFormCommand, type DeltaFormState} from '../../../flight-harness/src/providers/delta/form.js';
import type {DeltaResultsLocation} from '../../../flight-harness/src/providers/delta/results-page.js';
import {deltaDomCabins, deltaDomSearchFailures, validDeltaDomPageResult, validDeltaDomProduct, validDeltaDomQuery, validDeltaDomRow,
  type DeltaDomPageAction, type DeltaDomPageInput, type DeltaDomPageResult, type DeltaDomSearchFailure} from '../../../flight-harness/src/providers/delta/dom-protocol.js';
import {define, list, maxPageResultBytes, neverSecret, observes, oneOf, optionalKeys, phase, smallResultBytes, text, type Phase} from './guards.js';
// What the incumbent extension's Delta observer returns (the local observer adds coverage states).
export type DeltaObservation={state:'watching'}|{state:'captured';data:DeltaOffersCapture}|{state:'provider-error'|'invalid-response'|'capture-too-large'|'query-mismatch'};

// Delta search operations. Owned by the Delta search work; `page-operations.ts`
// places them after the account and identity entries.

const deltaDomActs: Record<DeltaDomPageAction, boolean> = {
  state: false, 'read-details': false, 'read-fares': false,
  'show-more-results': true, 'open-filter': true, 'close-filter': true, 'open-details': true, 'close-details': true, 'open-fares': true, 'acknowledge-basic': true, select: true,
};
const deltaDomAction = oneOf(Object.keys(deltaDomActs) as DeltaDomPageAction[]);

// A Delta result list holds at most 50 rows, so no key list is longer.
const rowKey = (value: unknown) => text(value, 1600);
const rowKeys = (value: unknown) => list(value, 50, rowKey);
function deltaDomInput(value: unknown): value is DeltaDomPageInput {
  if (!optionalKeys(value, ['query', 'phase'], ['summaryOnly', 'expectedSummaryKeys', 'cabinSummaryKeys', 'expectedRows', 'key', 'cabin',
    'product', 'selected', 'currencyRows', 'currencyKeys', 'retainedKeys'])) return false;
  const has = (key: string) => Object.hasOwn(value, key);
  return validDeltaDomQuery(value.query) && phase(value.phase) &&
    (!has('summaryOnly') || value.summaryOnly === true) &&
    ['expectedSummaryKeys', 'cabinSummaryKeys', 'currencyRows', 'currencyKeys', 'retainedKeys'].every(key => !has(key) || rowKeys(value[key])) &&
    (!has('expectedRows') || Number.isInteger(value.expectedRows) && Number(value.expectedRows) >= 0 && Number(value.expectedRows) <= 1000) &&
    (!has('key') || rowKey(value.key)) &&
    (!has('cabin') || oneOf(deltaDomCabins)(value.cabin)) &&
    (!has('product') || validDeltaDomProduct(value.product)) &&
    (!has('selected') || validDeltaDomRow(value.selected));
}
const deltaWatchStates = ['watching', 'provider-error', 'invalid-response', 'capture-too-large', 'query-mismatch'] as const satisfies readonly DeltaObservation['state'][];
const deltaLocations = ['ready', 'waiting', 'unrecognized', 'untrusted', 'provider-error'] as const satisfies readonly DeltaResultsLocation[];

export const deltaOperations = {
  'delta-results-location': define<[Phase], DeltaResultsLocation>({
    world: 'ISOLATED', sources: ['delta'], maxResultBytes: smallResultBytes,
    args: (value): value is [Phase] => value.length === 1 && phase(value[0]),
    result: (value): value is DeltaResultsLocation => oneOf(deltaLocations)(value),
    acts: observes, secret: neverSecret,
  }),
  'delta-search-observer': define<['delta', 'install' | 'read' | 'remove'], DeltaObservation>({
    world: 'MAIN', sources: ['delta'], maxResultBytes: maxPageResultBytes,
    args: (value): value is ['delta', 'install' | 'read' | 'remove'] =>
      value.length === 2 && value[0] === 'delta' && oneOf(['install', 'read', 'remove'] as const)(value[1]),
    result: (value): value is DeltaObservation =>
      exactKeys(value, ['state']) ? oneOf(deltaWatchStates)(value.state)
        : exactKeys(value, ['state', 'data']) && value.state === 'captured' && validDeltaCapture(value.data),
    acts: observes, secret: neverSecret,
  }),
  // One Delta form observation or one revalidated form act; local policy chooses.
  'delta-form-step': define<[DeltaFormCommand, DeltaSearchQuery], DeltaFormState | DeltaFormActResult>({
    world: 'ISOLATED', sources: ['delta'], maxResultBytes: smallResultBytes,
    args: (value): value is [DeltaFormCommand, DeltaSearchQuery] =>
      value.length === 2 && validDeltaFormCommand(value[0]) && validDeltaQuery(value[1]),
    result: (value, args): value is DeltaFormState | DeltaFormActResult => validDeltaFormResult(value, args[0]),
    acts: args => deltaFormCommandActs(args[0]), secret: neverSecret,
  }),
  'delta-search-form-diagnostic': define<[DeltaSearchQuery], DeltaDomSearchFailure>({
    world: 'ISOLATED', sources: ['delta'], maxResultBytes: smallResultBytes,
    args: (value): value is [DeltaSearchQuery] => value.length === 1 && validDeltaQuery(value[0]),
    result: (value): value is DeltaDomSearchFailure => oneOf(deltaDomSearchFailures)(value),
    acts: observes, secret: neverSecret,
  }),
  // The extension supplies the packaged cabin catalog as the page function's
  // third argument; it is a constant and does not travel.
  'delta-dom-search-page': define<[DeltaDomPageAction, DeltaDomPageInput], DeltaDomPageResult>({
    world: 'ISOLATED', sources: ['delta'], maxResultBytes: maxPageResultBytes,
    args: (value): value is [DeltaDomPageAction, DeltaDomPageInput] => value.length === 2 && deltaDomAction(value[0]) && deltaDomInput(value[1]),
    result: (value): value is DeltaDomPageResult => validDeltaDomPageResult(value),
    acts: args => deltaDomActs[args[0]], secret: neverSecret,
  }),
} as const;
