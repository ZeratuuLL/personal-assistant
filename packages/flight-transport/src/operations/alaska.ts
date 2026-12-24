import {exactKeys} from '../../../browser-extension/src/protocol.js';
import {validAlaskaResultsData,type AlaskaResultsData,validAlaskaDateObservation,validAlaskaAirportObservation,alaskaCaptureLimit, alaskaContinueControls, alaskaFares, alaskaMaxPassengerCount, alaskaOptions, alaskaPassengers} from '../../../flight-harness/src/providers/alaska/protocol.js';
import type {AlaskaCapture, AlaskaCaptureKind, AlaskaPageInput, AlaskaPageInputs, AlaskaPageResult, AlaskaPageStep, AlaskaStepOutcome} from '../../../flight-harness/src/providers/alaska/protocol.js';
import {define, list, maxPageResultBytes, neverSecret, observes, oneOf, smallResultBytes} from './guards.js';

// Alaska search operations. Owned by the Alaska search work; `page-operations.ts`
// places them last.

type Field = keyof Required<AlaskaPageInput>;
const passengerCount = (value: unknown) => Number.isInteger(value) && Number(value) >= 0 && Number(value) <= alaskaMaxPassengerCount;
// Every field is a value the page function types or matches against a control's
// name. `fare` becomes part of a pattern there, so only the known fare names pass.
const fields: Record<Field, (value: unknown) => boolean> = {
  roundTrip: value => typeof value === 'boolean',
  field: oneOf(['From', 'To'] as const),
  code: value => typeof value === 'string' && /^[A-Z]{3}$/.test(value),
  dates: value => Array.isArray(value) && value.length >= 1 && value.length <= 2 &&
    value.every(entry => typeof entry === 'string' && /^\d{2}\/\d{2}\/\d{4}$/.test(entry)),
  passenger: oneOf(alaskaPassengers),
  direction: oneOf(['increase', 'decrease'] as const),
  from: passengerCount,
  option: oneOf(alaskaOptions),
  checked: value => typeof value === 'boolean',
  flight: value => typeof value === 'string' && /^[A-Z0-9]{2}\d{1,4}(?:,[A-Z0-9]{2}\d{1,4}){0,3}$/.test(value),
  fare: oneOf(alaskaFares),
  control: oneOf(alaskaContinueControls),
};

// Each step: whether it may click or type, its exact input fields and the
// outcomes it may report. Observations act on nothing; every action names one
// target and the state it expects.
type Rule<S extends AlaskaPageStep> = {acts: boolean; keys: readonly (keyof AlaskaPageInputs[S])[]; outcomes: readonly AlaskaStepOutcome[]};
const steps: {[S in AlaskaPageStep]: Rule<S>} = {
  trip: {acts: true, keys: ['roundTrip'], outcomes: ['done', 'pending', 'unrecognized']},
  airport: {acts: true, keys: ['field', 'code'], outcomes: ['done', 'unrecognized']},
  'pick-airport': {acts: true, keys: ['code'], outcomes: ['done', 'pending', 'unrecognized']},
  dates: {acts: true, keys: ['dates'], outcomes: ['done', 'pending', 'unrecognized']},
  'open-passengers': {acts: true, keys: [], outcomes: ['done', 'pending', 'unrecognized']},
  'passenger-counts': {acts: false, keys: [], outcomes: ['unrecognized']},
  'adjust-passenger': {acts: true, keys: ['passenger', 'direction', 'from'], outcomes: ['done', 'stale', 'unrecognized']},
  'close-passengers': {acts: true, keys: [], outcomes: ['done', 'pending', 'unrecognized']},
  'option-state': {acts: false, keys: [], outcomes: ['unrecognized']},
  'set-option': {acts: true, keys: ['option', 'checked'], outcomes: ['done', 'unrecognized']},
  submit: {acts: true, keys: [], outcomes: ['done', 'unrecognized']},
  'select-fare': {acts: true, keys: ['flight', 'fare'], outcomes: ['done', 'pending', 'absent', 'unavailable', 'unrecognized']},
  'show-more-results': {acts: true, keys: [], outcomes: ['done', 'unavailable', 'unrecognized']},
  'continue-fare': {acts: true, keys: ['control'], outcomes: ['done', 'pending', 'unrecognized']},
};
export const alaskaPageSteps = Object.keys(steps) as AlaskaPageStep[];
const alaskaStep = oneOf(alaskaPageSteps);
const alaskaInput = (step: AlaskaPageStep, value: unknown): value is AlaskaPageInput => {
  const keys = steps[step].keys as readonly Field[];
  return exactKeys(value, [...keys]) && keys.every(key => fields[key](value[key]));
};
const alaskaResult = (value: unknown, step: AlaskaPageStep, input:AlaskaPageInput): value is AlaskaPageResult => {
  if (oneOf(steps[step].outcomes)(value)) return true;
  if (step === 'dates') return validAlaskaDateObservation(value)&&(!Object.hasOwn(value,'category')||input.dates?.length===1);
  if (step === 'pick-airport') return validAlaskaAirportObservation(value);
  if (step === 'passenger-counts') return exactKeys(value, [...alaskaPassengers]) && alaskaPassengers.every(key => passengerCount(value[key]));
  if (step === 'option-state') return exactKeys(value, [...alaskaOptions]) && alaskaOptions.every(key => typeof value[key] === 'boolean');
  return false;
};

const capturedResponse = (value: unknown, keys: string[]): boolean =>
  exactKeys(value, keys) && Number.isInteger(value.status) && Number(value.status) >= 0 && Number(value.status) <= 599 &&
  typeof value.text === 'string' && value.text.length <= alaskaCaptureLimit;

export const alaskaOperations = {
  // `read` returns and clears the responses of one kind that the page received.
  'alaska-search-observer': define<['alaska', 'install'] | ['alaska', 'read', AlaskaCaptureKind], 'installed' | AlaskaCapture[]>({
    world: 'MAIN', sources: ['alaska'], maxResultBytes: maxPageResultBytes,
    args: (value): value is ['alaska', 'install'] | ['alaska', 'read', AlaskaCaptureKind] =>
      value[0] === 'alaska' && (value.length === 2 && value[1] === 'install' ||
        value.length === 3 && value[1] === 'read' && oneOf(['results', 'returns'] as const)(value[2])),
    result: (value, args): value is 'installed' | AlaskaCapture[] =>
      args[1] === 'install' ? value === 'installed'
        : list(value, 8, entry => capturedResponse(entry, ['kind', 'status', 'text']) && (entry as AlaskaCapture).kind === args[2]),
    acts: observes, secret: neverSecret,
  }),
  // One observation or one guarded action per call. `passenger-counts` and
  // `option-state` return their closed facts; every other step returns one of its
  // fixed outcomes. No step returns the page address or other free text.
  'alaska-search-page': define<[AlaskaPageStep, AlaskaPageInput], AlaskaPageResult>({
    world: 'ISOLATED', sources: ['alaska'], maxResultBytes: smallResultBytes,
    args: (value): value is [AlaskaPageStep, AlaskaPageInput] => value.length === 2 && alaskaStep(value[0]) && alaskaInput(value[0], value[1]),
    result: (value, args): value is AlaskaPageResult => alaskaResult(value, args[0], args[1]),
    acts: args => steps[args[0]].acts, secret: neverSecret,
  }),
  'alaska-results-data': define<[], AlaskaResultsData>({
    world: 'MAIN', sources: ['alaska'], maxResultBytes: maxPageResultBytes,
    args: (value): value is [] => value.length === 0,
    result: validAlaskaResultsData,
    acts: observes, secret: neverSecret,
  }),
} as const;
