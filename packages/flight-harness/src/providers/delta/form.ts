/** Delta's booking form through generic primitives: `state` reports closed facts about the
 * fixed controls; every other step performs exactly the named act after revalidating its
 * document, target and preconditions. The next step, option targets and time budget stay in
 * page-policy/delta-form.ts. This is the local successor of the extension's `deltaFormStep`;
 * its per-input bookkeeping (typed, picked, awaited, replayed) is held here per document and
 * element handle instead of in page data attributes, with the same lifetime. */
import {exactKeys} from '../../../../browser-extension/src/protocol.js';
import {attr, type DeltaDom, type El} from './dom.js';
import {dateLabel, deltaOrigin, deltaPaths, providerErrorCode, providerErrorShown} from './page-rules.js';
import type {DeltaSearchQuery} from './search-protocol.js';
import type {DeltaDomSearchFailure, DeltaPickerFailure} from './dom-protocol.js';

export const deltaFormFields = ['origin', 'destination'] as const;
export type DeltaFormField = typeof deltaFormFields[number];
export const deltaFormOptions = ['shopWithMiles', 'flexibleDate', 'basicFaresField', 'showExtraFareOnly', 'includeNearByAirport'] as const;
export type DeltaFormOption = typeof deltaFormOptions[number];
export type DeltaFormOptionState = 'checked' | 'unchecked' | 'unusable';
export type DeltaFormAirportStep = 'open-picker' | 'type-code' | 'replay-input' | 'pick-airport';
export type DeltaFormAction = {step: DeltaFormAirportStep; field: DeltaFormField} | {step: 'set-option'; option: DeltaFormOption; checked: boolean} | {step: 'submit'; options: Record<DeltaFormOption, boolean>};
export type DeltaFormCommand = {step: 'state'} | DeltaFormAction;
export interface DeltaFormOpenPicker {state: 'open'; field: DeltaFormField; primed: boolean; value: boolean; picked: boolean; awaited: boolean; replayed: boolean; options: boolean}
export type DeltaFormPicker = {state: 'none' | 'unusable'} | DeltaFormOpenPicker;
export type DeltaFormState = {form: 'provider-error' | 'unrecognized'} | {form: 'search'; committed: Record<DeltaFormField, boolean>; picker: DeltaFormPicker; options: Record<DeltaFormOption, DeltaFormOptionState>; discount: boolean};
export type DeltaFormActResult = 'done' | 'waiting' | 'submitted' | 'unrecognized' | 'provider-error';

// The step vocabulary's validators: the legacy `delta-form-step` page operation's wire
// (flight-transport/src/operations/delta.ts) and the policy tests check commands and results here.
const airportSteps: readonly DeltaFormAirportStep[] = ['open-picker', 'type-code', 'replay-input', 'pick-airport'];
const actResults: Record<DeltaFormAction['step'], readonly DeltaFormActResult[]> = {
    'open-picker': ['done', 'unrecognized', 'provider-error'], 'type-code': ['done', 'unrecognized', 'provider-error'],
    'replay-input': ['done', 'unrecognized', 'provider-error'], 'pick-airport': ['done', 'waiting', 'unrecognized', 'provider-error'],
    'set-option': ['done', 'unrecognized', 'provider-error'], 'submit': ['submitted', 'unrecognized', 'provider-error'],
};
const member = <T extends string>(values: readonly T[], value: unknown): value is T => typeof value === 'string' && (values as readonly string[]).includes(value);
const flags = (value: unknown, keys: readonly string[]): boolean => exactKeys(value, [...keys]) && keys.every(key => typeof value[key] === 'boolean');
export function validDeltaFormCommand(input: unknown): input is DeltaFormCommand {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
    const value = input as Record<string, unknown>;
    if (value.step === 'state') return exactKeys(value, ['step']);
    if (member(airportSteps, value.step)) return exactKeys(value, ['step', 'field']) && member(deltaFormFields, value.field);
    if (value.step === 'set-option') return exactKeys(value, ['step', 'option', 'checked']) && member(deltaFormOptions, value.option) && typeof value.checked === 'boolean';
    return value.step === 'submit' && exactKeys(value, ['step', 'options']) && flags(value.options, deltaFormOptions);
}
export const deltaFormCommandActs = (command: DeltaFormCommand): boolean => command.step !== 'state';
function validPicker(value: unknown): value is DeltaFormPicker {
    if (exactKeys(value, ['state'])) return value.state === 'none' || value.state === 'unusable';
    const facts = ['primed', 'value', 'picked', 'awaited', 'replayed', 'options'];
    return exactKeys(value, ['state', 'field', ...facts]) && value.state === 'open' && member(deltaFormFields, value.field) && facts.every(key => typeof value[key] === 'boolean');
}
export function validDeltaFormState(value: unknown): value is DeltaFormState {
    if (exactKeys(value, ['form'])) return value.form === 'provider-error' || value.form === 'unrecognized';
    return exactKeys(value, ['form', 'committed', 'picker', 'options', 'discount']) && value.form === 'search' && flags(value.committed, deltaFormFields) && validPicker(value.picker) &&
        exactKeys(value.options, [...deltaFormOptions]) && deltaFormOptions.every(option => member(['checked', 'unchecked', 'unusable'], (value.options as Record<string, unknown>)[option])) && typeof value.discount === 'boolean';
}
export function validDeltaFormResult(value: unknown, command: DeltaFormCommand): value is DeltaFormState | DeltaFormActResult {
    return command.step === 'state' ? validDeltaFormState(value) : member(actResults[command.step], value);
}

/** Bookkeeping for one form document: what this flow typed, picked and waited for, per input
 * element, and the one input replay per field. A new document starts empty. */
export class DeltaFormMarks {
    private document = '';
    private inputs = new Map<string, {primed?: string; picked?: string; awaited?: string}>();
    private replayed: Partial<Record<DeltaFormField, string>> = {};
    private pickedField: Partial<Record<DeltaFormField, string>> = {};
    of(dom: DeltaDom) {
        if (dom.document !== this.document) { this.document = dom.document; this.inputs.clear(); this.replayed = {}; this.pickedField = {}; }
        return {
            input: (node: string) => { let m = this.inputs.get(node); if (!m) { m = {}; this.inputs.set(node, m); } return m; },
            replayed: this.replayed, pickedField: this.pickedField,
        };
    }
}

const controlSelector = (field: DeltaFormField) => `#one-way-route-picker-${field}-button, #one-way-route-picker-apps-desktop-ow-${field}-button`;
const inputSelector = 'idp-predictive-search-mach-core input[id^="predictive_search_"]';
const optionSelector = '[role="listbox"][aria-label="predictive_search_list"] [role="option"]';
const labels = {origin: 'Origin', destination: 'Destination'} as const;

async function oneOf(dom: DeltaDom, selector: string): Promise<El | null> { const all = (await dom.query(selector)).filter(e => e.visible); return all.length === 1 ? all[0]! : null; }
async function formProviderError(dom: DeltaDom): Promise<boolean> {
    // The error may sit outside main; test leaf text too and never return it.
    return (await dom.query('[role="alert"],idp-notification,main')).some(e => e.visible && providerErrorCode.test(e.text)) || providerErrorShown(dom);
}
async function pickerOf(dom: DeltaDom, input: El): Promise<{picker: El; field: DeltaFormField | null} | null> {
    for (const picker of await dom.query('idp-predictive-search-mach-core'))
        if ((await dom.query('input[id^="predictive_search_"]', picker)).some(e => e.node === input.node)) {
            const label = (await dom.query('label', picker))[0]?.text;
            return {picker, field: label === 'Origin' ? 'origin' : label === 'Destination' ? 'destination' : null};
        }
    return null;
}
const choicesFor = async (dom: DeltaDom, picker: El, code: string) => {
    const out: El[] = [];
    for (const e of await dom.query(optionSelector, picker))
        if (e.visible && attr(e, 'title') === code && (await dom.query('.predictive-search__list__item__content--label', e))[0]?.text === code) out.push(e);
    return out;
};

export async function deltaFormStep(dom: DeltaDom, marks: DeltaFormMarks, command: DeltaFormCommand, query: DeltaSearchQuery, now = Date.now, pause = (ms: number) => new Promise(r => setTimeout(r, ms))): Promise<DeltaFormState | DeltaFormActResult> {
    const acting = command.step !== 'state', m = marks.of(dom);
    const refuse = () => acting ? 'unrecognized' as const : {form: 'unrecognized' as const};
    const page = await dom.page();
    if (page.origin !== deltaOrigin) return refuse();
    if (await formProviderError(dom)) return acting ? 'provider-error' : {form: 'provider-error'};
    if (page.pathname !== deltaPaths.form) return refuse();
    const codes = {origin: query.origin, destination: query.destination};
    const control = {origin: await oneOf(dom, controlSelector('origin')), destination: await oneOf(dom, controlSelector('destination'))};
    const trip = await oneOf(dom, '[role="combobox"][aria-label^="Trip Type,"]'), pax = await oneOf(dom, '[role="combobox"][aria-label^="Passenger Count,"]');
    const date = await oneOf(dom, 'button[aria-label^="Flight Date Field,"]'), button = await oneOf(dom, 'button#findFilghtsCta');
    if (!control.origin?.text.startsWith(query.origin) || !control.destination?.text.startsWith(query.destination) || attr(trip, 'aria-label') !== `Trip Type, ${query.returnDate == null ? 'One Way' : 'Round Trip'}` ||
        attr(pax, 'aria-label') !== `Passenger Count, ${query.adults}` || attr(date, 'aria-label') !== `Flight Date Field, DepartDate ${dateLabel(query.depart)}${query.returnDate == null ? '' : ' - ReturnDate ' + dateLabel(query.returnDate)}` ||
        !button || button.tag !== 'button' || button.props.disabled === true || button.text !== 'Find Flights') return refuse();
    // A deep link may show the IATA code without resolving its airport object; only a
    // committed code/city label counts.
    const committed = (field: DeltaFormField) => { const prefix = labels[field] + ', ' + codes[field] + ', ', name = attr(control[field], 'aria-label') ?? ''; return name.startsWith(prefix) && !!name.slice(prefix.length).trim(); };
    const inputs = (await dom.query(inputSelector)).filter(e => e.visible);
    const open = async () => {
        const input = inputs[0]; if (!input) return null;
        if (inputs.length > 1 || input.tag !== 'input' || input.props.disabled === true) return 'unusable' as const;
        const found = await pickerOf(dom, input); if (!found?.field) return 'unusable' as const;
        const {picker, field} = found, code = codes[field], mark = m.input(input.node);
        return {input, picker, field, code, primed: mark.primed === code, value: input.props.value === code, picked: mark.picked === code, awaited: mark.awaited === code,
            replayed: m.replayed[field] === code, options: (await dom.query('[role="option"]', picker)).some(e => e.visible)};
    };
    const checkbox = async (id: string) => { const e = await oneOf(dom, 'input#' + id); return e && e.props.disabled !== true ? e : null; };
    const discount = async () => { const meeting = (await dom.query('input#meeting-code-input'))[0]; return !!meeting && typeof meeting.props.value === 'string' && !!meeting.props.value.trim(); };
    const airportsDone = () => committed('origin') && committed('destination') && !inputs.length;
    if (command.step === 'state') {
        const p = await open(), options = {} as Record<DeltaFormOption, DeltaFormOptionState>;
        for (const id of deltaFormOptions) { const e = await checkbox(id); options[id] = e ? e.props.checked === true ? 'checked' : 'unchecked' : 'unusable'; }
        return {form: 'search', committed: {origin: committed('origin'), destination: committed('destination')},
            picker: p === null ? {state: 'none'} : p === 'unusable' ? {state: 'unusable'} : {state: 'open', field: p.field, primed: p.primed, value: p.value, picked: p.picked, awaited: p.awaited, replayed: p.replayed, options: p.options},
            options, discount: await discount()};
    }
    if (command.step === 'open-picker') {
        const target = control[command.field];
        if (committed(command.field) || inputs.length || !target || target.tag !== 'button' || target.props.disabled === true) return 'unrecognized';
        await dom.act(target, {kind: 'click'}); return 'done';
    }
    if (command.step === 'set-option') {
        const e = (deltaFormOptions as readonly string[]).includes(command.option) ? await checkbox(command.option) : null;
        if (!airportsDone() || !e || (e.props.checked === true) === command.checked) return 'unrecognized';
        await dom.act(e, {kind: 'click'});
        return ((await dom.query('input#' + command.option)).find(x => x.node === e.node)?.props.checked === true) === command.checked ? 'done' : 'unrecognized';
    }
    if (command.step === 'submit') {
        const names = Object.keys(command.options);
        if (!airportsDone() || names.length !== deltaFormOptions.length) return 'unrecognized';
        for (const id of deltaFormOptions) if (!names.includes(id) || (await checkbox(id))?.props.checked !== command.options[id]) return 'unrecognized';
        if (await discount()) return 'unrecognized';
        await dom.act(button, {kind: 'click'}); return 'submitted';
    }
    // The remaining steps act on the open picker of the named, uncommitted field.
    const p = await open(), field = command.field;
    if (!p || p === 'unusable' || p.field !== field || committed(field) || p.picked) return 'unrecognized';
    const {input, picker, code} = p, mark = m.input(input.node);
    if (command.step === 'type-code') {
        if (p.primed) return 'unrecognized';
        mark.primed = code;
        await dom.act(input, {kind: 'type', value: code, mode: 'native-set', events: ['input']});
        return (await dom.query(inputSelector)).find(e => e.node === input.node)?.props.value === code ? 'done' : 'unrecognized';
    }
    if (!p.primed || !p.value) return 'unrecognized';
    if (command.step === 'replay-input') {
        // A dropped first input event leaves the picker empty. One replay per field and search
        // document, only after a full option wait on this input found none.
        if (!p.awaited || p.options || p.replayed) return 'unrecognized';
        m.replayed[field] = code; await dom.act(input, {kind: 'dispatch', event: 'input'}); return 'done';
    }
    // pick-airport: a bounded local wait for the exact option, then one click. The option needs
    // the exact title AND displayed code; no first-result guessing.
    const deadline = now() + 2000;
    for (;;) {
        const facts = await dom.page();
        const current = (await dom.query(inputSelector)).filter(e => e.visible);
        if (facts.origin !== deltaOrigin || facts.pathname !== deltaPaths.form || current.length !== 1 || current[0]!.node !== input.node || current[0]!.props.value !== code) return 'unrecognized';
        const again = await pickerOf(dom, input);
        if (again?.picker.node !== picker.node || again.field !== field) return 'unrecognized';
        if (mark.picked === code) return 'waiting';
        const choices = await choicesFor(dom, picker, code);
        if (choices.length === 1) {
            mark.picked = code; m.pickedField[field] = code;
            await dom.act(choices[0]!, {kind: 'click'}); return 'done';
        }
        if (now() >= deadline) { mark.awaited = code; return 'waiting'; }
        await pause(100);
    }
}

/** Read-only finite diagnostic for a form that did not become submittable. */
export async function deltaSearchFormDiagnostic(dom: DeltaDom, marks: DeltaFormMarks, query: DeltaSearchQuery): Promise<DeltaDomSearchFailure> {
    const page = await dom.page(), m = marks.of(dom);
    if (page.origin !== deltaOrigin || page.pathname !== deltaPaths.form) return 'form-location';
    const a = await oneOf(dom, controlSelector('origin')), b = await oneOf(dom, controlSelector('destination'));
    for (const [field, code, control] of [['origin', query.origin, a], ['destination', query.destination, b]] as const) {
        const all = await dom.query(controlSelector(field)), shown = all.filter(e => e.visible);
        if (!all.length) return `form-${field}-absent`; if (!shown.length) return `form-${field}-hidden`; if (shown.length > 1) return `form-${field}-multiple`;
        if (!control?.text.startsWith(code)) return `form-${field}-mismatch`;
    }
    if (attr(await oneOf(dom, '[role="combobox"][aria-label^="Trip Type,"]'), 'aria-label') !== `Trip Type, ${query.returnDate == null ? 'One Way' : 'Round Trip'}`) return 'form-trip';
    if (attr(await oneOf(dom, '[role="combobox"][aria-label^="Passenger Count,"]'), 'aria-label') !== 'Passenger Count, ' + query.adults) return 'form-passengers';
    if (attr(await oneOf(dom, 'button[aria-label^="Flight Date Field,"]'), 'aria-label') !== 'Flight Date Field, DepartDate ' + dateLabel(query.depart) + (query.returnDate == null ? '' : ' - ReturnDate ' + dateLabel(query.returnDate))) return 'form-dates';
    const button = await oneOf(dom, 'button#findFilghtsCta');
    if (!button || button.tag !== 'button' || button.props.disabled === true || button.text !== 'Find Flights') return 'form-submit';
    const input = await oneOf(dom, inputSelector);
    const isCommitted = (label: string, code: string, control: El | null) => { const prefix = label + ', ' + code + ', ', name = attr(control, 'aria-label') ?? ''; return name.startsWith(prefix) && !!name.slice(prefix.length).trim(); };
    if (input && input.tag === 'input') {
        const found = await pickerOf(dom, input), label = found ? (await dom.query('label', found.picker))[0]?.text : undefined;
        if (label !== 'Origin' && label !== 'Destination') return 'form-airport-picker-label';
        const code = label === 'Origin' ? query.origin : query.destination, field: DeltaFormField = label === 'Origin' ? 'origin' : 'destination';
        if (isCommitted(label, code, label === 'Origin' ? a : b)) return 'form-airport-picker-committed';
        const mark = m.input(input.node);
        if (mark.primed !== code) return 'form-airport-picker-unprimed';
        if (input.props.value !== code) return 'form-airport-picker-input';
        const choices = await choicesFor(dom, found!.picker, code);
        if (!choices.length) return 'form-airport-picker-empty'; if (choices.length > 1) return 'form-airport-picker-ambiguous';
        const choice = mark.picked === code ? 'picked' : m.pickedField[field] === code ? 'reopened' : 'unpicked';
        return `form-picker-${field}-origin-${isCommitted('Origin', query.origin, a) ? 'committed' : 'unresolved'}-destination-${isCommitted('Destination', query.destination, b) ? 'committed' : 'unresolved'}-choice-${choice}` as DeltaPickerFailure;
    }
    if (input) return 'form-airport-picker';
    if (!isCommitted('Origin', query.origin, a) || !isCommitted('Destination', query.destination, b)) return 'form-unresolved-airport';
    for (const [id, checked] of [['shopWithMiles', false], ['flexibleDate', false], ['basicFaresField', true], ['showExtraFareOnly', false], ['includeNearByAirport', false]] as const) {
        const e = await oneOf(dom, 'input#' + id);
        if (!e || e.tag !== 'input' || e.props.disabled === true || (e.props.checked === true) !== checked) return 'form-checkboxes';
    }
    const meeting = (await dom.query('input#meeting-code-input'))[0];
    if (meeting && typeof meeting.props.value === 'string' && meeting.props.value.trim()) return 'form-discount';
    return 'form-ready';
}
