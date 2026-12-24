/** Alaska's search form and result list, recognised and driven locally through
 * browser-primitives reads and guarded batches (requirement 0). It is the local
 * successor of browser-extension/src/alaska-search-page.ts: the same steps, the same
 * accessible names and the same outcome vocabulary, so the flow (search.ts) decides
 * exactly as before. Every selector, name and page rule lives here; the extension
 * only reads nodes and performs the one action a batch names after re-checking it.
 *
 * Per-search page state that the old page function kept on `window` (the airport
 * association, the one-time reveal and entry claims) is kept here, and the claims
 * that must survive a lost reply are also page marks set before their effect. */
import type {ReadField, PropName, ReadRow, BatchStep, SelectorPath, TextMode} from '../../../../browser-extension/src/primitives/wire.js';
import {tabPlacement} from '../../../../domain_api/tab-placement.js';
import {flightTrace} from '../../flight-trace.js';
import {AlaskaTab, attribute, clean, css, cssIdent, selfPath} from './page.js';
import type {AlaskaAirportGuard, AlaskaAirportGuardReason, AlaskaContinueControl, AlaskaDateCategory, AlaskaDateDiagnostic, AlaskaDateObservation, AlaskaFare,
    AlaskaOption, AlaskaOptionState, AlaskaPassenger, AlaskaPassengerCounts, AlaskaStepOutcome} from './protocol.js';

const attributeNames = ['aria-label', 'aria-labelledby', 'id', 'aria-disabled', 'disabled', 'aria-checked', 'aria-valuenow', 'role', 'type', 'value', 'slot',
    'part', 'selected', 'aria-selected', 'aria-expanded', 'open', 'for', 'aria-invalid', 'href'];
const propNames: PropName[] = ['checked', 'disabled', 'value', 'readOnly', 'type'];
const fields: ReadField[] = ['node', 'tag', 'text', 'attributes', 'props', 'visible'];
/** How long an acknowledged date reveal may leave the same input collapsed before it is
 * entered directly. The live probe saw a rendering tab expand it within 176 ms. */
export const alaskaRevealGraceMs = 1000;
/** A round-trip input host's native input. */
const rangeBoxPath: SelectorPath = ['shadow', css('input[type="text"][placeholder="MM/DD/YYYY"]')];

/** One element as local code sees it. `text` is flattened text: slot-assigned nodes
 * stand for their slot, as the accessible names on Alaska's components are built. */
export interface El {
    node: string; tag: string; text: string; visible: boolean;
    attr(name: string): string | null; has(name: string): boolean;
    checked: boolean; disabled: boolean; value: string; readOnly: boolean; row: ReadRow;
}
function el(row: ReadRow): El {
    const props = row.props ?? {};
    return {
        node: row.node!, tag: (row.tag ?? '').toLowerCase(), text: clean(row.text), visible: row.visible === true, row,
        attr: name => attribute(row, name), has: name => attribute(row, name) !== null,
        checked: props.checked === true, disabled: props.disabled === true, value: typeof props.value === 'string' ? props.value : '', readOnly: props.readOnly === true,
    };
}
const one = <T>(list: T[]): T | undefined => list.length === 1 ? list[0] : undefined;
const unique = (list: El[]) => [...new Map(list.map(e => [e.node, e])).values()];
const enabled = (e: El) => !e.disabled && e.attr('aria-disabled') !== 'true';
const usable = (e: El) => e.visible && enabled(e) && !e.has('disabled');
const checkedState = (e: El) => e.tag === 'input' ? e.checked : e.attr('aria-checked') === 'true';
const flightCode = /\b[A-Z0-9]{2}\s+\d{1,4}\b/g;

export type AlaskaPickResult = {state: 'done' | 'pending'} | {state: 'unrecognized'; guard?: AlaskaAirportGuard};
type Claim = {field: 'From' | 'To'; box: string; host?: string; revealed?: true; selection?: {code: string; list: string; option: string; slot: string};
    /** Trace facts only: when the code was typed, and how many pick observations ran. */
    typedAt?: number; attempts?: number};
type Inventory = {box: El; host: El; dropdown: El; list: El; entries: El[]; option: El};

const roles: Record<string, string> = {radio: 'input[type="radio"]', checkbox: 'input[type="checkbox"]', button: 'button,input[type="submit"],input[type="button"]',
    combobox: 'input[role="combobox"]', spinbutton: 'input[type="number"]', option: 'option', group: 'fieldset'};

export class AlaskaSearchPage {
    private claim: Claim | undefined;
    private date: {entry?: {value: string; unfocused: boolean}; revealed?: true; revealedAt?: number; replaced?: true; wait?: {kind: 'reveal' | 'settle'; facts: string}} = {};
    /** The round-trip Dates control's claims: one reveal of the departure input, then one entry per input in order. */
    private range: {revealed?: true; revealedAt?: number; entries: string[]} = {entries: []};
    constructor(readonly tab: AlaskaTab) {}

    // ---------- reading ----------
    /** `text` is the rows' text mode, `slotted` by default. Option names use `content`, the flattened
     * textContent the incumbent named options by (live r5d: Auro renders an option label as several
     * text nodes, which `slotted` joins with spaces, so `(SEA-` never matched). */
    async find(path: SelectorPath, root?: string, text: TextMode = 'slotted'): Promise<El[]> {
        return (await this.tab.read(path, fields, {...root ? {root} : {}, attributes: attributeNames, props: propNames, text, limit: 500})).map(el);
    }
    private async textOf(path: SelectorPath, root?: string): Promise<string | undefined> {
        const rows = await this.tab.read(path, ['text'], {...root ? {root} : {}, text: 'slotted', limit: 2});
        return rows.length === 1 ? clean(rows[0]!.text) : undefined;
    }
    /** The light-DOM accessible name, as the page function computed it. */
    private async name(e: El, labels?: Map<string, string>, owners?: Map<string, string>): Promise<string> {
        const label = e.attr('aria-label'); if (label) return label.trim();
        const ids = e.attr('aria-labelledby');
        if (ids) return (await Promise.all(ids.split(/\s+/).map(async id => await this.textOf([css('#' + cssIdent(id))]) ?? ''))).join(' ').trim();
        const id = e.attr('id');
        if (id) { const own = owners ? owners.get(id) : await this.textOf([css(`label[for="${id.replace(/"/g, '\\"')}"]`)]); if (own !== undefined) return own; }
        const wrap = labels?.get(e.node); if (wrap !== undefined) return wrap;
        return e.tag === 'input' && ['submit', 'button'].includes(e.attr('type') ?? '') ? e.value.trim() : e.text;
    }
    /** Wrapping labels of the controls a step names (closest label wins). */
    private async wrappingLabels(control: string): Promise<Map<string, string>> {
        const map = new Map<string, string>();
        for (const label of await this.find([css(`label:has(${control})`)]))
            for (const inner of await this.find([css(control)], label.node)) map.set(inner.node, label.text);
        return map;
    }
    private async byRole(role: string, match: (name: string) => boolean, root?: string): Promise<El[]> {
        const selector = `[role="${role}"]` + (roles[role] ? ',' + roles[role] : '');
        const found = (await this.find([css(selector)], root, role === 'option' ? 'content' : 'slotted')).filter(e => e.visible);
        const labels = role === 'radio' || role === 'checkbox' ? await this.wrappingLabels(roles[role]!) : undefined;
        const out: El[] = [];
        // label[for] owners, read once per lookup: the first label naming an id wins.
        const owners = new Map<string, string>();
        for (const label of await this.find([css('label[for]')])) { const id = label.attr('for')!; if (!owners.has(id)) owners.set(id, label.text); }
        for (const e of found) if (match(await this.name(e, labels, owners))) out.push(e);
        return out;
    }
    /** A component control's accessible name, resolved only inside its own shadow root
     * (`host`); undefined when a reference is missing or names disagree. */
    private async componentName(e: El, host: string): Promise<string | undefined> {
        const explicit = e.attr('aria-label'), ids = e.attr('aria-labelledby');
        let labelled: string | undefined;
        if (ids !== null) {
            if (!ids.trim()) return;
            const parts = await Promise.all(ids.trim().split(/\s+/).map(id => this.textOf(['shadow', css('#' + cssIdent(id))], host)));
            if (parts.some(p => p === undefined)) return;
            labelled = clean(parts.join(' '));
            if (!labelled || explicit !== null && clean(explicit) !== labelled) return;
        }
        if (explicit !== null) return clean(explicit) || undefined;
        if (labelled !== undefined) return labelled;
        if (e.tag === 'input') {
            const labels: El[] = [];
            for (const label of await this.find(['shadow', css('label')], host)) {
                if (e.attr('id') && label.attr('for') === e.attr('id')) { labels.push(label); continue; }
                if ((await this.find([css('input')], label.node)).some(x => x.node === e.node)) labels.push(label);
            }
            return labels.length === 1 ? labels[0]!.text || undefined : undefined;
        }
        return e.text || undefined;
    }
    /** Shadow controls of `tag` hosts (in the document or the given component roots):
     * exactly one `selector` control per visible host, matched by component name. */
    private async planbookControls(tag: string, selector: string, match: (name: string) => boolean, groups: El[] = []): Promise<El[] | undefined> {
        const hosts = unique([...await this.find([css(tag)]), ...(await Promise.all(groups.map(g => this.find(['shadow', css(tag)], g.node)))).flat()]);
        const found: El[] = [];
        for (const host of hosts) {
            if (!host.visible) continue;
            const controls = await this.find(['shadow', css(selector)], host.node);
            if (controls.length !== 1) return;
            const control = controls[0]!; if (!control.visible) continue;
            const label = await this.componentName(control, host.node); if (label === undefined) return;
            if (match(label)) { if (!usable(host) || !usable(control)) return; found.push(control); }
        }
        return found;
    }
    private async click(node: string, expectations: Parameters<AlaskaTab['act']>[2] = []) {
        return (await this.tab.act(node, {kind: 'click'}, expectations)).performed;
    }

    // ---------- trip ----------
    async trip(roundTrip: boolean): Promise<AlaskaStepOutcome> {
        const label = roundTrip ? 'Round trip' : 'One way';
        const radio = one(await this.byRole('radio', n => n === label)); if (!radio) return 'unrecognized';
        if (!checkedState(radio)) await this.click(radio.node);
        const after = one(await this.byRole('radio', n => n === label));
        return after && checkedState(after) ? 'done' : 'pending';
    }

    // ---------- airports ----------
    private async airportControl(field: 'From' | 'To'): Promise<{box: El; host?: El; dropdown?: El} | undefined> {
        const agrees = (e: El) => !e.has('aria-label') || e.attr('aria-label')!.trim() === field;
        const candidates = await this.byRole('combobox', n => n === field);
        let known: {host: El; dropdown: El} | undefined;
        for (const host of await this.find([css('planbook-combobox')])) {
            const labels = await this.find([css(':scope > [slot="label"]')], host.node);
            if (!labels.some(e => e.text === field)) continue;
            if (labels.length !== 1 || labels[0]!.tag !== 'span' || !usable(host) || !agrees(host)) return;
            const dropdown = one((await this.find(['shadow', css('*')], host.node)).filter(e => e.tag.startsWith('auro-formkit-combobox-dropdown-'))); if (!dropdown) return;
            const trigger = one((await this.find([css('[slot="trigger"]')], dropdown.node)).filter(e => e.tag.startsWith('auro-formkit-combobox-input-'))); if (!trigger) return;
            if (![dropdown, trigger].every(e => usable(e) && agrees(e))) return;
            const box = one(await this.find(['shadow', css('input[role="combobox"]')], trigger.node)); if (!box) return;
            candidates.push(box); known = {host, dropdown};
        }
        const box = one(unique(candidates));
        if (!box || !usable(box) || box.readOnly || !agrees(box)) return;
        return {box, ...known};
    }
    /** The retained association's menu, its options and the one exact option. */
    private async inventory(code: string): Promise<{value: Inventory} | {reason: AlaskaAirportGuardReason}> {
        const claim = this.claim;
        if (!claim?.host) return {reason: 'claim-host'};
        const current = await this.airportControl(claim.field);
        if (current?.box.node !== claim.box) return {reason: 'retained-input'};
        if (current.host?.node !== claim.host || !current.dropdown) return {reason: 'retained-host'};
        if (current.box.value !== code) return {reason: 'typed-value'};
        const list = one(await this.find([css(':scope > planbook-menu[role="listbox"]')], current.host.node)); if (!list) return {reason: 'menu-count'};
        const entries = await this.find([css('auro-menuoption,[role="option"]')], list.node, 'content');
        if (entries.length > 256) return {reason: 'inventory-limit'};
        if (entries.some(e => e.tag !== 'auro-menuoption')) return {reason: 'option-family'};
        if (entries.some(e => e.attr('role') !== 'option')) return {reason: 'option-role'};
        const values = entries.filter(e => e.attr('value') === code), names = entries.filter(e => (e.attr('aria-label') ?? e.text).includes('(' + code + '-'));
        if (values.length !== 1) return {reason: 'exact-value-count'};
        if (names.length !== 1) return {reason: 'exact-name-count'};
        if (values[0]!.node !== names[0]!.node) return {reason: 'name-value-disagreement'};
        const expanded = current.box.attr('aria-expanded');
        if ([current.host, list].some(e => e.has('aria-expanded') && e.attr('aria-expanded') !== expanded)) return {reason: 'expansion-conflict'};
        return {value: {box: current.box, host: current.host, dropdown: current.dropdown, list, entries, option: values[0]!}};
    }
    private async commitment(code: string): Promise<{state: 'refused'; reason?: AlaskaAirportGuardReason} | {state: 'pending' | 'done'; current: Inventory}> {
        const found = await this.inventory(code); if ('reason' in found) return {state: 'refused', reason: found.reason};
        const current = found.value, option = current.option;
        const selected = current.entries.filter(e => e.has('selected') || e.attr('aria-selected') === 'true');
        if (!selected.length) return {state: 'pending', current};
        // Auro also marks its highlighted option ARIA-selected: that alone is pending.
        if (selected.length === 1 && selected[0]!.node === option.node && !option.has('selected') && option.attr('aria-selected') === 'true') return {state: 'pending', current};
        if (selected.length !== 1) return {state: 'refused', reason: 'positive-marker-count'};
        if (selected[0]!.node !== option.node) return {state: 'refused', reason: 'positive-marker-target'};
        if (!option.has('selected')) return {state: 'refused', reason: 'missing-selected-marker'};
        if (option.attr('aria-selected') !== 'true') return {state: 'refused', reason: 'selected-aria-conflict'};
        return {state: !current.list.visible && !current.dropdown.has('open') && current.box.attr('aria-expanded') === 'false' ? 'done' : 'pending', current};
    }
    async airport(field: 'From' | 'To', code: string): Promise<AlaskaStepOutcome> {
        const control = await this.airportControl(field); if (!control) return 'unrecognized';
        const {box, host} = control;
        if (this.claim?.box === box.node && this.claim.selection) return 'unrecognized';
        this.claim = {field, box: box.node, ...host ? {host: host.node} : {}};
        // A committed, closed selection of this airport (the form restores the last
        // search) completes without typing: rewriting it would reopen its popup.
        if (host && box.value === code) {
            const committed = await this.commitment(code);
            if (committed.state === 'done' && !(await this.byRole('option', n => n.includes('(' + code + '-'))).length) return 'done';
        }
        const typed = await this.tab.act(box.node, {kind: 'type', value: code, mode: 'native-set', focus: true, events: ['input', 'change']}, [{label: 'usable', visible: true}]);
        if (typed.performed) this.claim.typedAt = Date.now();
        return typed.performed ? 'done' : 'unrecognized';
    }
    async pickAirport(code: string): Promise<AlaskaPickResult> {
        const attempt = this.claim ? this.claim.attempts = (this.claim.attempts ?? 0) + 1 : 1;
        // Every refusal names its guard in the trace, value-free (live r5: the terminal diagnostic
        // alone had lost it): the matching option count, this pick's attempt and the time since typing.
        const refused = (phase: string, reason?: AlaskaAirportGuardReason): AlaskaPickResult => {
            const guard = reason ? `${phase}-${reason}` as AlaskaAirportGuard : undefined, typedAt = this.claim?.typedAt;
            flightTrace('search', 'alaska-airport-guard', 'point', {source: 'alaska', cause: guard ?? `${phase}-unnamed`,
                counts: {options: options.length, attempt, ...typedAt === undefined ? {} : {'ms-since-type': Math.max(0, Date.now() - typedAt)}}});
            return {state: 'unrecognized', ...guard ? {guard} : {}};
        };
        const options = await this.byRole('option', n => n.includes('(' + code + '-'));
        const claim = this.claim;
        // After the one selection event: only observe the claimed nodes; never select again.
        if (claim?.selection) {
            if (claim.selection.code !== code) return refused('later', 'claimed-code');
            const observed = await this.commitment(code);
            if (observed.state === 'refused') return refused('later', observed.reason);
            if (observed.current.list.node !== claim.selection.list) return refused('later', 'claimed-list-replaced');
            if (observed.current.option.node !== claim.selection.option) return refused('later', 'claimed-option-replaced');
            return {state: observed.state === 'done' && !options.length ? 'done' : 'pending'};
        }
        let committed: Awaited<ReturnType<AlaskaSearchPage['commitment']>> | undefined;
        if (claim?.host && (await this.find([css('auro-menuoption[selected]')], claim.host)).length) committed = await this.commitment(code);
        if (!options.length) {
            if (committed?.state === 'done') return {state: 'done'};
            if (committed?.state === 'refused') return refused('passive', committed.reason);
            // One ordinary click on the same typed input reveals a collapsed menu; claimed first.
            if (claim?.host && !claim.revealed) {
                const current = await this.airportControl(claim.field);
                if (current?.box.node === claim.box && current.host?.node === claim.host && current.box.value === code) {
                    const list = one(await this.find([css(':scope > planbook-menu[role="listbox"]')], claim.host));
                    if (list && !list.visible) {
                        claim.revealed = true;
                        try { await this.click(claim.box, [{label: 'typed-value', prop: {name: 'value', equals: code}}]); } catch { return refused('reveal', 'dispatch-threw'); }
                    }
                }
            }
            return {state: 'pending'};
        }
        const option = one(options); if (!option) return refused('before', 'global-name-count');
        if (!claim?.host && option.tag !== 'auro-menuoption') { await this.click(option.node); return {state: 'done'}; }
        if (!claim) return refused('before', 'claim-missing');
        const found = await this.inventory(code); if ('reason' in found) return refused('before', found.reason);
        const current = found.value;
        if (current.option.node !== option.node) return refused('before', 'global-target-disagreement');
        if (current.entries.some(e => e.has('selected'))) return refused('before', 'selected-marker');
        if (current.entries.some(e => e.node !== option.node && e.attr('aria-selected') === 'true')) return refused('before', 'competing-aria-marker');
        if (current.box.attr('aria-expanded') !== 'true') return refused('before', 'input-not-expanded');
        const focus = (await this.tab.read(selfPath, ['focus'], {root: current.box.node}))[0]?.focus;
        if (!focus?.active) return refused('before', 'native-focus');
        const slots = await this.find(['shadow', css('slot')], option.node);
        if (slots.length > 16) return refused('before', 'slot-limit');
        const shown = slots.filter(usable);
        if (shown.length !== 1) return refused('before', slots.length === 0 ? 'slot-missing' : shown.length === 0 ? 'slot-not-usable' : 'visible-slot-many');
        if (![current.host, current.box, current.list, option, current.dropdown].every(e => e.visible)) return refused('before', 'not-visible');
        const slot = shown[0]!;
        claim.selection = {code, list: current.list.node, option: option.node, slot: slot.node};
        // Auro commits an option on a composed mousedown on its visible slot; a click
        // does not. G0 v1.1's press stops after the mousedown.
        try {
            const result = await this.tab.batch([
                {op: 'find', path: selfPath, root: slot.node, into: 'slot', limit: 1},
                {op: 'expect', reg: 'slot', label: 'slot', count: 1, visible: true},
                {op: 'mark.set', name: 'pa-airport-selection', reg: 'slot', value: code},
                {op: 'act', reg: 'slot', action: {kind: 'press', until: 'mousedown'}},
            ]);
            if (result.stoppedAt !== null) return refused('before', 'slot-not-usable');
        } catch { return refused('dispatch', 'dispatch-threw'); }
        const observed = await this.commitment(code);
        if (observed.state === 'refused') return refused('after', observed.reason);
        if (observed.current.option.node !== option.node) return refused('after', 'claimed-option-replaced');
        const remaining = await this.byRole('option', n => n.includes('(' + code + '-'));
        return {state: observed.state === 'done' && !remaining.length ? 'done' : 'pending'};
    }

    // ---------- dates ----------
    async dates(values: string[]): Promise<AlaskaStepOutcome | AlaskaDateObservation> {
        const result = await this.dateStep(values);
        // A step that is no longer pending ends any open date wait.
        if ((typeof result === 'string' ? result : result.state) !== 'pending') await this.endDateWait(result === 'done' ? 'completed' : 'failed');
        return result;
    }
    private async dateStep(values: string[]): Promise<AlaskaStepOutcome | AlaskaDateObservation> {
        const refuse = (diagnostic: AlaskaDateDiagnostic): AlaskaDateObservation => ({state: 'unrecognized', diagnostic});
        const fieldsShown = (await this.find([css('input[placeholder="MM/DD/YYYY"]')])).filter(e => e.visible);
        const hosts = await this.find([css('planbook-datepicker')]);
        const claimed = this.date.entry || this.date.revealed;
        if (claimed && (values.length !== 1 || hosts.length !== 1)) return refuse('target-replaced');
        if ((this.range.revealed || this.range.entries.length) && (values.length !== 2 || hosts.length !== 1)) return refuse('target-replaced');
        if (values.length === 2 && hosts.length) return this.rangeStep(hosts, fieldsShown.length, values, refuse);
        if (values.length === 1 && hosts.length) {
            if (hosts.length !== 1 || fieldsShown.length) return refuse('host');
            const host = hosts[0]!;
            const agrees = (e: El) => !e.has('aria-label') || e.attr('aria-label')!.trim() === 'Date';
            const enabledControl = (e: El) => enabled(e) && !e.has('disabled') && agrees(e);
            const labels = await this.find([css(':scope > [slot="label"]')], host.node);
            if (labels.length !== 1 || labels[0]!.tag !== 'span' || labels[0]!.text !== 'Date' || !labels[0]!.visible) return refuse('label');
            if (!host.visible || !enabledControl(host)) return refuse('disabled');
            const dropdown = one((await this.find(['shadow', css('*')], host.node)).filter(e => e.tag.startsWith('auro-formkit-datepicker-dropdown-')));
            if (!dropdown) return refuse('dropdown');
            if (!enabledControl(dropdown)) return refuse('disabled');
            const trigger = one(await this.find([css('div[slot="trigger"]')], dropdown.node)); if (!trigger) return refuse('trigger');
            if (!enabledControl(trigger)) return refuse('disabled');
            const inputHost = one((await this.find([css('[type="date"]')], trigger.node)).filter(e => e.tag.startsWith('auro-formkit-datepicker-input-')));
            if (!inputHost) return refuse('input-host');
            if (!enabledControl(inputHost)) return refuse('disabled');
            return this.auroDate(inputHost.node, values[0]!, refuse);
        }
        if (fieldsShown.length < values.length) return refuse('native-input');
        for (const [i, value] of values.entries()) {
            const field = fieldsShown[i]!;
            const result = await this.tab.batch([
                {op: 'find', path: selfPath, root: field.node, into: 'field', limit: 1},
                {op: 'expect', reg: 'field', label: 'field', count: 1},
                {op: 'act', reg: 'field', action: {kind: 'type', value, mode: 'native-set', focus: true, events: ['input', 'change']}},
                {op: 'act', reg: 'field', action: {kind: 'dispatch', event: 'blur'}},
                {op: 'act', reg: 'field', action: {kind: 'dispatch', event: 'focusout'}},
                {op: 'read', reg: 'field', fields: ['props'], props: ['value']},
            ]);
            const read = result.results.at(-1);
            const current = read?.op === 'read' && typeof read.rows[0]?.props?.value === 'string' ? read.rows[0].props.value : '';
            if (result.stoppedAt !== null || current !== value) return alaskaDateRefusal(values, current, fieldsShown.length === 1 ? 'legacy-one' : 'legacy-many');
        }
        return 'done';
    }
    /** The one-way Date control: two data-only batches per poll at most. The observing
     * batch re-finds the native input and reads its facts; the effect batch re-finds it,
     * checks it is the node already claimed, sets its claim mark and only then acts. */
    private async auroDate(inputHost: string, value: string, refuse: (d: AlaskaDateDiagnostic) => AlaskaDateObservation): Promise<AlaskaStepOutcome | AlaskaDateObservation> {
        const boxPath: SelectorPath = ['shadow', css('input[type="text"][placeholder="MM/DD/YYYY"]')];
        const claimMark = this.date.entry ? 'pa-date-entry' : this.date.revealed ? 'pa-date-reveal' : undefined;
        const observed = await this.tab.batch([
            {op: 'find', path: boxPath, root: inputHost, into: 'box', limit: 2},
            {op: 'expect', reg: 'box', label: 'native-input', count: 1},
            ...claimMark ? [{op: 'expect' as const, reg: 'box', label: 'target-replaced', sameAs: claimMark}] : [],
            {op: 'mark.get', name: 'pa-date-entry', into: 'entry'},
            {op: 'read', reg: 'box', fields: ['visible', 'rect', 'focus', 'attributes', 'props'], attributes: ['aria-invalid', 'disabled', 'aria-disabled', 'aria-label'], props: ['value', 'readOnly', 'disabled']},
        ]);
        if (observed.stoppedAt !== null) return refuse(observed.label === 'target-replaced' ? 'target-replaced' : 'native-input');
        const entryMark = observed.results.find(r => r.op === 'mark.get');
        const read = observed.results.at(-1), row = read?.op === 'read' ? read.rows[0] : undefined;
        if (!row) return refuse('native-input');
        const box = el({...row, node: 'box'});
        if (!enabled(box) || box.has('disabled') || box.readOnly || (box.has('aria-label') && box.attr('aria-label')!.trim() !== 'Date')) return refuse('disabled');
        const entry = this.date.entry;
        const rect = row.rect, collapsed = !row.visible || !rect || rect.w <= 0 || rect.h <= 0;
        if (entry) {
            if (entryMark?.op !== 'mark.get' || !entryMark.present || entryMark.value !== value || entry.value !== value) return refuse('target-replaced');
            // Losing the window does not prove the field lost focus; an entry made
            // without focus never had it. The exact value must also validate
            // (aria-invalid="false"); until it does the form is never submitted.
            if (!entry.unfocused && (!row.focus?.document || row.focus.active) || box.attr('aria-invalid') !== 'false') {
                await this.traceDateWait('settle', row, collapsed);
                return {state: 'pending', diagnostic: 'settle'};
            }
            return box.value === entry.value ? 'done' : alaskaDateRefusal([value], box.value, 'auro');
        }
        // Without system focus Chrome suppresses focus events, so a focus never reveals
        // the collapsed input; its input handling still works, so enter directly. The
        // same holds when an acknowledged reveal left the same input collapsed for the
        // grace (visible-period calls c-29895f17916b9d3b, c-16f00f4321dd6a2b: a tab that
        // was not rendering): the direct entry is used once, with no further focus.
        const unfocused = !row.focus?.document;
        const stalled = this.date.revealedAt !== undefined && Date.now() - this.date.revealedAt >= alaskaRevealGraceMs;
        if (!unfocused && collapsed && !stalled) {
            await this.traceDateWait('reveal', row, collapsed);
            if (!this.date.revealed) {
                this.date.revealed = true;
                try {
                    const revealed = await this.tab.batch([
                        {op: 'find', path: boxPath, root: inputHost, into: 'box', limit: 2},
                        {op: 'expect', reg: 'box', label: 'native-input', count: 1},
                        {op: 'mark.get', name: 'pa-date-reveal', into: 'prior'},
                        {op: 'expect', reg: 'prior', label: 'reveal-claimed', count: 0},
                        {op: 'mark.set', name: 'pa-date-reveal', reg: 'box'},
                        {op: 'act', reg: 'box', action: {kind: 'focus'}},
                    ]);
                    if (revealed.stoppedAt !== null) return refuse('reveal');
                    this.date.revealedAt = Date.now();
                } catch { return refuse('reveal'); }
            }
            return {state: 'pending', diagnostic: 'reveal'};
        }
        const direct = unfocused || collapsed;
        this.date.entry = {value, unfocused: direct};
        try {
            const entered = await this.tab.batch([
                {op: 'find', path: boxPath, root: inputHost, into: 'box', limit: 2},
                {op: 'expect', reg: 'box', label: 'native-input', count: 1},
                ...this.date.revealed ? [{op: 'expect' as const, reg: 'box', label: 'target-replaced', sameAs: 'pa-date-reveal'}] : [],
                {op: 'mark.get', name: 'pa-date-entry', into: 'prior'},
                {op: 'expect', reg: 'prior', label: 'entry-claimed', count: 0},
                {op: 'mark.set', name: 'pa-date-entry', reg: 'box', value},
                {op: 'act', reg: 'box', action: {kind: 'type', value, mode: 'native-set', focus: !this.date.revealed && !direct, events: ['input', 'change']}},
            ]);
            if (entered.stoppedAt !== null) return refuse(entered.label === 'target-replaced' ? 'target-replaced' : 'entry');
        } catch { return refuse('entry'); }
        // The provider's own handling departs focus; it is observed on a later poll.
        await this.traceDateWait('settle', row, collapsed);
        return {state: 'pending', diagnostic: 'settle'};
    }
    /** The round-trip Dates control as the live page showed it (r32, signed in, Round trip): the
     * one `planbook-datepicker` carries `range` and the visible label "Dates", no element on the
     * way carries an aria-label, and its trigger holds exactly two input hosts, departure first. */
    private async rangeStep(hosts: El[], fieldsShown: number, values: string[], refuse: (d: AlaskaDateDiagnostic) => AlaskaDateObservation): Promise<AlaskaStepOutcome | AlaskaDateObservation> {
        if (hosts.length !== 1 || fieldsShown) return refuse('host');
        const host = hosts[0]!;
        const plain = (e: El) => enabled(e) && !e.has('disabled') && !e.has('aria-label');
        const labels = await this.find([css(':scope > [slot="label"]')], host.node);
        if (labels.length !== 1 || labels[0]!.tag !== 'span' || labels[0]!.text !== 'Dates' || !labels[0]!.visible) return refuse('label');
        const marked = await this.tab.read(selfPath, ['attributes'], {root: host.node, attributes: ['range'], limit: 1});
        if (marked.length !== 1 || attribute(marked[0]!, 'range') === null) return refuse('host');
        if (!host.visible || !plain(host)) return refuse('disabled');
        const dropdown = one((await this.find(['shadow', css('*')], host.node)).filter(e => e.tag.startsWith('auro-formkit-datepicker-dropdown-')));
        if (!dropdown) return refuse('dropdown');
        if (!plain(dropdown)) return refuse('disabled');
        const trigger = one(await this.find([css('div[slot="trigger"]')], dropdown.node)); if (!trigger) return refuse('trigger');
        if (!plain(trigger)) return refuse('disabled');
        const inputs = (await this.find([css('[type="date"]')], trigger.node)).filter(e => e.tag.startsWith('auro-formkit-datepicker-input-'));
        if (inputs.length !== 2) return refuse('input-host');
        if (!inputs.every(plain)) return refuse('disabled');
        return this.auroRange(host.node, [inputs[0]!.node, inputs[1]!.node], values, refuse);
    }
    /** Departure, then return, with the one-way control's reveal and claims. One observing batch
     * per poll re-finds both native inputs and the range host; each effect batch re-finds its
     * input, sets that input's claim mark and only then acts. The departure alone never
     * validates (live: aria-invalid stays "true"), so the return follows the departure's exact
     * value; the step completes only when both inputs and the range host validate. */
    private async auroRange(host: string, inputHosts: [string, string], values: string[], refuse: (d: AlaskaDateDiagnostic) => AlaskaDateObservation): Promise<AlaskaStepOutcome | AlaskaDateObservation> {
        const state = this.range, entries = state.entries;
        const box = (i: number): BatchStep[] => [
            {op: 'find', path: rangeBoxPath, root: inputHosts[i]!, into: `box-${i}`, limit: 2},
            {op: 'expect', reg: `box-${i}`, label: 'native-input', count: 1},
        ];
        const claim = (i: number): BatchStep[] => entries[i] !== undefined ? [{op: 'expect', reg: `box-${i}`, label: 'target-replaced', sameAs: `pa-date-entry-${i}`}]
            : i === 0 && state.revealed ? [{op: 'expect', reg: 'box-0', label: 'target-replaced', sameAs: 'pa-date-reveal-0'}] : [];
        const read = (i: number): BatchStep => ({op: 'read', reg: `box-${i}`, fields: ['visible', 'rect', 'focus', 'attributes', 'props'],
            attributes: ['aria-invalid', 'disabled', 'aria-disabled', 'aria-label'], props: ['value', 'readOnly', 'disabled']});
        const observed = await this.tab.batch([
            ...box(0), ...claim(0), ...box(1), ...claim(1),
            {op: 'mark.get', name: 'pa-date-entry-0', into: 'entry-0'},
            {op: 'mark.get', name: 'pa-date-entry-1', into: 'entry-1'},
            {op: 'find', path: selfPath, root: host, into: 'host', limit: 1},
            {op: 'expect', reg: 'host', label: 'host', count: 1},
            read(0), read(1),
            {op: 'read', reg: 'host', fields: ['attributes'], attributes: ['validity']},
        ]);
        if (observed.stoppedAt !== null) return refuse(observed.label === 'target-replaced' || observed.label === 'host' ? observed.label : 'native-input');
        const marks = observed.results.filter(r => r.op === 'mark.get');
        const [row0, row1, hostRow] = observed.results.flatMap(r => r.op === 'read' ? [r.rows[0]] : []);
        if (!row0 || !row1 || !hostRow) return refuse('native-input');
        const rows = [row0, row1], boxes = rows.map(row => el({...row, node: 'box'}));
        if (boxes.some(b => !enabled(b) || b.has('disabled') || b.readOnly || b.has('aria-label'))) return refuse('disabled');
        for (const [i, value] of entries.entries()) {
            const mark = marks[i];
            if (mark?.op !== 'mark.get' || !mark.present || mark.value !== value || value !== values[i]) return refuse('target-replaced');
        }
        const collapsed = (row: ReadRow) => !row.visible || !row.rect || row.rect.w <= 0 || row.rect.h <= 0;
        if (entries.length === 2) {
            if (boxes.some(b => b.attr('aria-invalid') !== 'false') || attribute(hostRow, 'validity') !== 'valid') {
                await this.traceDateWait('settle', row1, collapsed(row1));
                return {state: 'pending', diagnostic: 'settle'};
            }
            return boxes.every((b, i) => b.value === values[i]) ? 'done' : refuse('value');
        }
        if (entries.length === 1) return boxes[0]!.value === values[0] ? this.rangeEntry(1, inputHosts, values, row1, collapsed(row1), refuse) : refuse('value');
        // The one-way reveal: one focus of the departure input (live, one click revealed both
        // inputs), and the direct entry once that leaves it collapsed for the grace.
        const stalled = state.revealedAt !== undefined && Date.now() - state.revealedAt >= alaskaRevealGraceMs;
        if (row0.focus?.document && collapsed(row0) && !stalled) {
            await this.traceDateWait('reveal', row0, true);
            if (!state.revealed) {
                state.revealed = true;
                try {
                    const revealed = await this.tab.batch([
                        ...box(0),
                        {op: 'mark.get', name: 'pa-date-reveal-0', into: 'prior'},
                        {op: 'expect', reg: 'prior', label: 'reveal-claimed', count: 0},
                        {op: 'mark.set', name: 'pa-date-reveal-0', reg: 'box-0'},
                        {op: 'act', reg: 'box-0', action: {kind: 'focus'}},
                    ]);
                    if (revealed.stoppedAt !== null) return refuse('reveal');
                    state.revealedAt = Date.now();
                } catch { return refuse('reveal'); }
            }
            return {state: 'pending', diagnostic: 'reveal'};
        }
        return this.rangeEntry(0, inputHosts, values, row0, collapsed(row0), refuse);
    }
    /** One claimed entry of input `i`. A person types the departure into the input the reveal
     * focused, then clicks the return and types it: the return is focused first unless it is
     * entered directly (no system focus, or a collapsed input). */
    private async rangeEntry(i: 0 | 1, inputHosts: [string, string], values: string[], row: ReadRow, collapsed: boolean,
        refuse: (d: AlaskaDateDiagnostic) => AlaskaDateObservation): Promise<AlaskaDateObservation> {
        const value = values[i]!, direct = !row.focus?.document || collapsed, reg = `box-${i}`;
        this.range.entries.push(value);
        try {
            const entered = await this.tab.batch([
                {op: 'find', path: rangeBoxPath, root: inputHosts[i], into: reg, limit: 2},
                {op: 'expect', reg, label: 'native-input', count: 1},
                ...i === 0 && this.range.revealed ? [{op: 'expect' as const, reg, label: 'target-replaced', sameAs: 'pa-date-reveal-0'}] : [],
                {op: 'mark.get', name: `pa-date-entry-${i}`, into: 'prior'},
                {op: 'expect', reg: 'prior', label: 'entry-claimed', count: 0},
                {op: 'mark.set', name: `pa-date-entry-${i}`, reg, value},
                {op: 'act', reg, action: {kind: 'type', value, mode: 'native-set', focus: !direct && !(i === 0 && this.range.revealed), events: ['input', 'change']}},
            ]);
            if (entered.stoppedAt !== null) return refuse(entered.label === 'target-replaced' ? 'target-replaced' : 'entry');
        } catch { return refuse('entry'); }
        await this.traceDateWait('settle', row, collapsed);
        return {state: 'pending', diagnostic: 'settle'};
    }
    /** Decision 1 (value-free): what a rendering-dependent date wait (reveal or settle) saw.
     * Its start and its end or failure carry the tab's facts, read once each from `tab.state`:
     * visibilityState (`unknown` when G0 cannot read it), frozen, discarded, and the placement.
     * Every start, end and change in between carries the input's facts: document focus, input
     * focus, visibility and rect state. */
    private async traceDateWait(kind: 'reveal' | 'settle', row: ReadRow, collapsed: boolean): Promise<void> {
        const facts = JSON.stringify({'document-focus': row.focus?.document ? 1 : 0, 'input-active': row.focus?.active ? 1 : 0, 'input-visible': row.visible ? 1 : 0, 'input-collapsed': collapsed ? 1 : 0});
        const wait = this.date.wait;
        if (wait?.kind === kind) {
            if (wait.facts !== facts) { wait.facts = facts; flightTrace('search', 'alaska-date-wait', 'point', {source: 'alaska', cause: kind, counts: JSON.parse(facts)}); }
            return;
        }
        await this.endDateWait('completed');
        this.date.wait = {kind, facts};
        flightTrace('search', 'alaska-date-wait', 'start', {source: 'alaska', cause: kind, counts: {...JSON.parse(facts), ...await this.tabFacts()}});
    }
    /** Ends the open date wait, if any: the next state was reached, the step was refused, or
     * the date deadline passed. */
    async endDateWait(outcome: 'completed' | 'failed' | 'timeout'): Promise<void> {
        const wait = this.date.wait;
        if (!wait) return;
        this.date.wait = undefined;
        flightTrace('search', 'alaska-date-wait', 'end', {source: 'alaska', cause: wait.kind, outcome, counts: {...JSON.parse(wait.facts), ...await this.tabFacts()}});
    }
    private async tabFacts(): Promise<Record<string, number>> {
        const state = await this.tab.grant.call('tab.state', {tab: this.tab.tab}).catch(() => undefined);
        return {[`placement-${tabPlacement('alaska')}`]: 1, [`visibility-${state?.visibilityState ?? 'unknown'}`]: 1, frozen: state?.frozen ? 1 : 0, discarded: state?.discarded ? 1 : 0};
    }

    // ---------- passengers ----------
    private async counterGroups(): Promise<El[] | undefined> {
        const groups = (await this.find([css('planbook-counter-group')])).filter(e => e.visible);
        return groups.some(g => !usable(g)) ? undefined : groups;
    }
    private async passengerControls(passenger: AlaskaPassenger): Promise<El[] | undefined> {
        const labels = {adults: ['Adults'], children: ['Children', 'Children Open children passenger information drawer'], lapInfants: ['Lap infants', 'Lap infants Open children passenger information drawer']};
        const groups = await this.counterGroups(); if (!groups) return;
        const shadow = await this.planbookControls('planbook-counter', 'div[role="spinbutton"]', n => labels[passenger].includes(n), groups);
        if (!shadow) return;
        const patterns = {adults: /^Adults$/, children: /^Children/, lapInfants: /^Lap infants/};
        return unique([...await this.byRole('spinbutton', n => patterns[passenger].test(n)), ...shadow]);
    }
    private async passengerToggle(): Promise<El | undefined> {
        const found = await this.byRole('button', n => /^Passengers/.test(n));
        for (const host of await this.find([css('planbook-counter-group')])) {
            if (!host.visible) continue;
            if (!usable(host)) return;
            const dropdown = one((await this.find(['shadow', css('*')], host.node)).filter(e => e.tag.startsWith('auro-formkit-counter-dropdown-')));
            if (!dropdown || !usable(dropdown)) return;
            const control = one(await this.find(['shadow', css('div#trigger[role="button"]')], dropdown.node));
            if (!control || !usable(control) || await this.componentName(control, dropdown.node) !== 'Passengers 1 adult') return;
            found.push(control);
        }
        return one(unique(found));
    }
    async passengers(open: boolean): Promise<AlaskaStepOutcome> {
        const toggle = await this.passengerToggle(), adults = await this.passengerControls('adults');
        if (!toggle || !usable(toggle) || !adults || adults.length > 1) return 'unrecognized';
        if ((adults.length === 1) === open) return 'done';
        await this.click(toggle.node); return 'pending';
    }
    private async readCount(passenger: AlaskaPassenger): Promise<{control: El; count: number} | undefined> {
        const controls = await this.passengerControls(passenger), control = controls && one(controls);
        if (!control || !usable(control)) return;
        const raw = control.attr('aria-valuenow');
        if (raw !== null && !/^\d+$/.test(raw)) return;
        const count = raw === null ? Number(control.text.match(/\d+/)?.[0]) : Number(raw);
        return Number.isInteger(count) && count >= 0 ? {control, count} : undefined;
    }
    async passengerCounts(): Promise<AlaskaPassengerCounts | 'unrecognized'> {
        const counts = {} as AlaskaPassengerCounts;
        for (const passenger of ['adults', 'children', 'lapInfants'] as const) {
            const found = await this.readCount(passenger); if (!found) return 'unrecognized';
            counts[passenger] = found.count;
        }
        return counts;
    }
    async adjustPassenger(passenger: AlaskaPassenger, direction: 'increase' | 'decrease', from: number): Promise<AlaskaStepOutcome> {
        const found = await this.readCount(passenger); if (!found) return 'unrecognized';
        if (found.count !== from) return 'stale';
        const label = direction === 'increase' ? '+' : '−';
        const control = found.control;
        const buttons = control.attr('role') === 'spinbutton' ? await this.byRole('button', n => n === label, control.node) : [];
        // The observed counter: its own +/- component button, in its own root.
        const part = direction === 'increase' ? 'controlPlus' : 'controlMinus';
        const parts = await this.find([css(`:scope > auro-counter-button[part="${part}"]`)], control.node);
        if (parts.length) {
            if (parts.length !== 1 || !usable(parts[0]!)) return 'unrecognized';
            const native = one(await this.find(['shadow', css('button')], parts[0]!.node));
            if (!native || await this.componentName(native, parts[0]!.node) !== label) return 'unrecognized';
            buttons.push(native);
        }
        const button = one(unique(buttons)); if (!button || !usable(button)) return 'unrecognized';
        // The count is re-checked in the same injection, immediately before the click.
        const result = await this.tab.batch([
            {op: 'find', path: selfPath, root: control.node, into: 'control', limit: 1},
            {op: 'expect', reg: 'control', label: 'stale', count: 1, ...control.has('aria-valuenow') ? {attr: {name: 'aria-valuenow', equals: String(from)}} : {}},
            {op: 'find', path: selfPath, root: button.node, into: 'button', limit: 1},
            {op: 'expect', reg: 'button', label: 'button', count: 1, visible: true},
            {op: 'act', reg: 'button', action: {kind: 'click'}},
        ]);
        return result.stoppedAt === null ? 'done' : result.label === 'stale' ? 'stale' : 'unrecognized';
    }

    // ---------- options and submit ----------
    private async optionBox(option: AlaskaOption): Promise<El | undefined> {
        const label = {points: 'Use points', flexibleDates: 'Flexible dates'}[option];
        const shadow = await this.planbookControls('planbook-checkbox', 'input[type="checkbox"]', n => n === label); if (!shadow) return;
        const control = one(unique([...await this.byRole('checkbox', n => n === label), ...shadow]));
        return control && usable(control) ? control : undefined;
    }
    async optionState(): Promise<AlaskaOptionState | 'unrecognized'> {
        const state = {} as AlaskaOptionState;
        for (const option of ['points', 'flexibleDates'] as const) {
            const found = await this.optionBox(option); if (!found) return 'unrecognized';
            state[option] = checkedState(found);
        }
        return state;
    }
    async setOption(option: AlaskaOption, checked: boolean): Promise<AlaskaStepOutcome> {
        const target = await this.optionBox(option); if (!target) return 'unrecognized';
        if (checkedState(target) !== checked) await this.click(target.node, target.tag === 'input' ? [{label: 'stale', prop: {name: 'checked', equals: !checked}}] : []);
        return 'done';
    }
    async submit(): Promise<AlaskaStepOutcome> {
        const shadow = await this.planbookControls('planbook-button', 'button', n => n === 'Search flights'); if (!shadow) return 'unrecognized';
        const button = one(unique([...await this.byRole('button', n => n === 'Search flights'), ...shadow]));
        if (!button || !usable(button)) return 'unrecognized';
        await this.click(button.node); return 'done';
    }

    // ---------- results ----------
    private async results(): Promise<El | undefined> {
        return (await this.find([css('main')])).filter(e => e.visible).at(-1);
    }
    /** The fare groups listed for `flight`: a group belongs to the nearest enclosing
     * element whose text names flight numbers. dom.read has no ancestor step, so the
     * candidates are the elements enclosing a group whose flight numbers equal the
     * request, and each group is tied to the innermost such element. */
    async selectFare(flight: string, fare: AlaskaFare): Promise<AlaskaStepOutcome> {
        const main = await this.results(); if (!main) return 'unrecognized';
        const groups = await this.byRole('group', n => n === 'Select a fare', main.node);
        if (!groups.length) return 'pending';
        const flights = (text: string) => [...new Set((text.match(flightCode) ?? []).map(x => x.replace(/\s+/g, '')))].join(',');
        const wanted = new Set(groups.map(g => g.node)), matching = new Map<string, El>();
        const containers = (await this.find([css(':scope *:has(fieldset,[role="group"])')], main.node)).filter(c => flights(c.text) === flight);
        for (const container of containers) {
            const inside = (await this.find([css('fieldset,[role="group"]')], container.node)).filter(g => wanted.has(g.node));
            if (inside.length === 1) matching.set(inside[0]!.node, groups.find(g => g.node === inside[0]!.node)!);
        }
        if (!matching.size) return 'absent';
        const group = one([...matching.values()]); if (!group) return 'unrecognized';
        const pattern = new RegExp('^' + fare + '(?: |$)');
        const fares = await this.byRole('button', n => pattern.test(n), group.node);
        if (fares.length > 1) return 'unrecognized';
        const target = fares[0];
        if (!target || !enabled(target)) return 'unavailable';
        await this.click(target.node); return 'done';
    }
    async showMore(): Promise<AlaskaStepOutcome> {
        const main = await this.results(); if (!main) return 'unrecognized';
        const more = await this.byRole('button', n => n === 'Show more results', main.node);
        if (more.length > 1) return 'unrecognized';
        if (!more[0] || !enabled(more[0])) return 'unavailable';
        await this.click(more[0].node); return 'done';
    }
    /** The continue control after the outbound fare. Live r32 call 2 (Main outbound): "Continue
     * with flights" is an `fs-auro-button` with data-testid `select-non-refundable`, slotted in
     * an `fs-auro-dialog` beside `select-refundable` ("Make it refundable"). Its native button is
     * in the host's shadow root, which a document read never reaches (real-fl3 pressed nothing for
     * 60 s), so it is found as submit() finds planbook-button's: inside its own host, by name.
     * Only the non-refundable host is ever read for a control; a seen host of another shape is
     * refused.
     *
     * The host is in the page before the dialog opens (live: computed visibility hidden, dialog
     * without `open`), and the dialog's 0.3 s visibility transition may never advance in a hidden
     * tab, so the dialog's `open` attribute decides and neither the host's nor its button's
     * computed visibility is required. One press per search at most. */
    async continueFare(control: AlaskaContinueControl): Promise<AlaskaStepOutcome> {
        if (this.continuePressed) return 'done';
        const label = {saver: 'Continue with Saver', flights: 'Continue with flights'}[control];
        const named = await this.byRole('button', n => n === label);
        const facts: Record<string, number> = {named: named.length};
        let offers: El[] = [], shadow: El[] = [], refused = false;
        if (control === 'flights') {
            offers = await this.find([css('fs-auro-dialog[open] fs-auro-button[data-testid="select-non-refundable"]')]);
            facts['non-refundable'] = offers.length;
            facts.dialogs = (await this.find([css('fs-auro-dialog')])).length;
            facts['open-dialogs'] = (await this.find([css('fs-auro-dialog[open]')])).length;
            facts.refundable = (await this.find([css('fs-auro-button[data-testid="select-refundable"]')])).length;
        }
        if (offers.length) {
            const host = offers[0]!, plain = (e: El) => enabled(e) && !e.has('disabled');
            const natives = offers.length === 1 ? await this.find(['shadow', css('button')], host.node) : [];
            facts.shadow = natives.length;
            const native = one(natives);
            refused = !native || !plain(host) || !plain(native) || await this.componentName(native, host.node) !== label;
            // The host and its own native button are one control.
            if (!refused) shadow = [native!];
            named.splice(0, named.length, ...named.filter(e => e.node !== host.node));
        }
        const button = refused ? undefined : one(unique([...named, ...shadow]));
        this.traceContinue(refused ? 'refused' : button ? 'pressed' : 'pending', facts);
        if (refused) return 'unrecognized';
        if (!button) return 'pending';
        // Claimed before the effect: a press whose reply is lost is never repeated.
        this.continuePressed = true;
        await this.click(button.node); return 'done';
    }
    private continueFacts: string | undefined;
    private continuePressed = false;
    /** Value-free: what each continue poll saw (on a change only), and the press. */
    private traceContinue(cause: 'pending' | 'pressed' | 'refused', counts: Record<string, number>): void {
        const key = cause + JSON.stringify(counts);
        if (key === this.continueFacts) return;
        this.continueFacts = key;
        flightTrace('search', 'alaska-continue', 'point', {source: 'alaska', cause, counts});
    }
}


/** Classifies only the already-read failed value: never success, never a page read. */
export function alaskaDateRefusal(values: string[], value: string, branch: 'auro' | 'legacy-one' | 'legacy-many'): AlaskaDateObservation {
    if (values.length !== 1) return {state: 'unrecognized', diagnostic: 'value'};
    const parse = (text: string): [number, number, number] | undefined => {
        const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text), iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
        if (!slash && !iso) return;
        const year = Number(slash ? slash[3] : iso![1]), month = Number(slash ? slash[1] : iso![2]), day = Number(slash ? slash[2] : iso![3]);
        const days = [31, year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
        if (year < 1 || month < 1 || month > 12 || day < 1 || day > days[month - 1]!) return;
        return [year, month, day];
    };
    const expected = parse(values[0]!), actual = parse(value);
    let kind: 'empty' | 'same-full-slash' | 'same-full-iso' | 'different-valid-full' | 'incomplete-numeric' | 'unsupported-invalid' = 'unsupported-invalid';
    if (value === '') kind = 'empty';
    else if (actual && expected) kind = actual.every((part, index) => part === expected[index]) ? (value.includes('/') ? 'same-full-slash' : 'same-full-iso') : 'different-valid-full';
    else {
        const partial = /^(\d{1,2})\/(\d{1,2})(?:\/(?:\d{2})?)?$/.exec(value) ?? /^\d{2}-(\d{2})-(\d{2})$/.exec(value);
        if (partial) { const month = Number(partial[1]), day = Number(partial[2]), days = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]; if (month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1]!) kind = 'incomplete-numeric'; }
    }
    return {state: 'unrecognized', diagnostic: 'value', category: `${branch}-${kind}` as AlaskaDateCategory};
}
