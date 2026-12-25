/** The ISOLATED-world page function of browser-primitives (g0-contract.md sections 1, 3, 5, 6).
 *
 * Chrome serializes `primitivePage.toString()` into the page's isolated world, so this function is
 * self-contained: every helper lives inside it and it has no module closure. It knows no source,
 * selector, page text or page meaning; selectors, sequences and conditions arrive as data.
 *
 * Page-side state lives in this document's isolated world only, so node handles, marks and the
 * redaction set die with the document. Every effect and its guards run synchronously in one
 * invocation. Values of password inputs, credential targets and filled nodes are never returned
 * and never compared. */
import type {Action, BatchStep, CredentialFacts, FieldEvent, PathStep, ReadField, ReadRow, PropName, FormMethod} from './wire.js';

export type PageRequest =
    | {op: 'bind'; origin: string}
    | {op: 'read'; origin: string; scope: string; params: {root?: string; path: PathStep[]; fields: ReadField[]; attributes?: string[]; props?: PropName[]; digest?: {salt: string; of: 'text' | 'ownText' | 'value' | {attribute: string}; require?: {minLength: number; maxLength: number; charset: 'digits' | 'alnum' | 'printable'}}; text?: 'content' | 'slotted' | 'rendered'; limit?: number; maxText?: number; maxNodes?: number}}
    | {op: 'act'; origin: string; scope: string; params: {node: string; action: Action}}
    | {op: 'batch'; origin: string; scope: string; params: {steps: BatchStep[]}}
    | {op: 'tag'; origin: string; scope: string; node: string; tag: string; compare: boolean}
    | {op: 'cred.prepare'; origin: string; scope: string; params: {targets: {username?: string; password?: string; submit?: string}; mode: 'native-set' | 'keys'; submit: 'click' | 'none'; world: 'ISOLATED' | 'MAIN'; check?: {target: 'username' | 'password'; ownKeyPrefix: string; path: string[]}}}
    | {op: 'cred.fill'; origin: string; scope: string; fill: string; targets: {username?: string; password?: string; submit?: string}; facts: string; submitMethod: FormMethod | null; secret: {username?: string; password?: string} | null; phase: 'fill' | 'fill-submit' | 'submit' | 'tag' | 'verify' | 'clear'; unsent?: true; wrote?: true; tag?: string; events?: FieldEvent[]}
    | {op: 'cred.clear'; origin: string; scope: string; nodes: string[]};
export type PageReply = {ok: true; result: unknown} | {ok: false; code: string; effects?: number};

export function primitivePage(request: PageRequest): PageReply | Promise<PageReply> {
    type Store = {scopes: Map<string, {nodes: Map<string, Element>; ids: WeakMap<Element, string>; marks: Map<string, {node: Element; value: string | null}>; prepared: WeakSet<Element>; written: WeakMap<Element, string>}>; redacted: WeakSet<Element>};
    const g = globalThis as typeof globalThis & {__paPrimitivesV1?: Store};
    const store = g.__paPrimitivesV1 ??= {scopes: new Map(), redacted: new WeakSet()};
    const fail = (code: string, effects = 0): PageReply => ({ok: false, code, ...effects ? {effects} : {}});
    if (window !== window.top) return fail('document-changed');
    if (location.origin !== request.origin) return fail('unauthorized-origin');
    if (request.op === 'bind') {
        const state = document.readyState;
        // Navigation evidence only (never authentication): null when unavailable.
        let responseStatus: number | null = null;
        try {
            const entry = performance.getEntriesByType('navigation')[0] as (PerformanceEntry & {responseStatus?: unknown}) | undefined;
            if (typeof entry?.responseStatus === 'number' && Number.isSafeInteger(entry.responseStatus) && entry.responseStatus > 0) responseStatus = entry.responseStatus;
        } catch { /* unavailable */ }
        const visibility = document.visibilityState as string;
        return {ok: true, result: {origin: location.origin, readyState: state === 'loading' || state === 'interactive' ? state : 'complete', responseStatus,
            visibilityState: visibility === 'visible' || visibility === 'hidden' || visibility === 'prerender' ? visibility : 'unknown'}};
    }
    let scope = store.scopes.get(request.scope);
    if (!scope) { scope = {nodes: new Map(), ids: new WeakMap(), marks: new Map(), prepared: new WeakSet(), written: new WeakMap()}; store.scopes.set(request.scope, scope); }
    const own = scope;
    const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
    const handleOf = (el: Element): string | null => {
        const known = own.ids.get(el);
        if (known) return known;
        if (own.nodes.size >= 2048) return null;
        const id = randomId(); own.nodes.set(id, el); own.ids.set(el, id); return id;
    };
    const nodeOf = (id: string): Element | null => { const el = own.nodes.get(id); return el && el.isConnected && el.ownerDocument === document ? el : null; };
    const isInput = (el: Element): el is HTMLInputElement => el instanceof HTMLInputElement;
    /** Prepared or filled fields and password inputs are withheld. A `data-pa-private`
     * mark also withholds inputs on or under the marked element except submit, button,
     * reset, image, checkbox and radio inputs. The attribute action remembers existing
     * fields immediately. Later additions are remembered when checked under the mark.
     * Remembered fields stay withheld for this document, even after removal or replacement.
     * The mark does not cross shadow or frame boundaries or cover textarea, select,
     * contenteditable or page text repeating a value. CSS selectors can still test the
     * HTML value attribute, as with password inputs. */
    const redacted = (el: Element) => {
        if (isInput(el) && !/^(?:submit|button|reset|image|checkbox|radio)$/.test(el.type) && el.closest('[data-pa-private]')) store.redacted.add(el);
        return store.redacted.has(el) || isInput(el) && el.type === 'password';
    };
    const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();
    const nativeValue = (el: Element): string | null => {
        for (const proto of [HTMLInputElement.prototype, HTMLTextAreaElement.prototype, HTMLSelectElement.prototype]) {
            if (proto.isPrototypeOf(el)) { const get = Object.getOwnPropertyDescriptor(proto, 'value')?.get; return get ? String(get.call(el)) : null; }
        }
        return null;
    };
    const setValue = (el: Element, value: string): boolean => {
        for (const proto of [HTMLInputElement.prototype, HTMLTextAreaElement.prototype, HTMLSelectElement.prototype]) {
            if (proto.isPrototypeOf(el)) { const set = Object.getOwnPropertyDescriptor(proto, 'value')?.set; if (!set) return false; set.call(el, value); return true; }
        }
        return false;
    };
    const visible = (el: Element) => {
        if (!el.isConnected || el.getClientRects().length === 0) return false;
        const style = getComputedStyle(el);
        return style.visibility !== 'hidden' && style.display !== 'none';
    };
    const focusOf = (el: Element) => {
        const root = el.getRootNode() as Document | ShadowRoot;
        return {document: document.hasFocus(), active: (root.activeElement ?? null) === el};
    };
    const resolve = (path: readonly PathStep[], root: Element | Document | null, max: number): {nodes: Element[]; complete: boolean} | null => {
        let current: (Element | Document | ShadowRoot)[] = [root ?? document];
        let complete = true;
        for (const step of path) {
            const next: (Element | ShadowRoot)[] = [];
            for (const item of current) {
                if (step === 'shadow') { if (item instanceof Element && item.shadowRoot) next.push(item.shadowRoot); continue; }
                if (step === 'parent') { const up = item instanceof Element ? item.parentElement : null; if (up) next.push(up); continue; }
                if (step === 'host') {
                    const root = item instanceof ShadowRoot ? item : item instanceof Element ? item.getRootNode() : null;
                    if (root instanceof ShadowRoot) next.push(root.host);
                    continue;
                }
                if ('closest' in step) {
                    if (!(item instanceof Element)) continue;
                    let up: Element | null;
                    try { up = item.closest(step.closest); } catch { return null; }
                    if (up) next.push(up);
                    continue;
                }
                let found: NodeListOf<Element>;
                try { found = item.querySelectorAll(step.css); } catch { return null; }
                for (const el of found) { if (next.length >= max) { complete = false; break; } next.push(el); }
            }
            current = [...new Set(next)];
        }
        return {nodes: current.filter((n): n is Element => n instanceof Element), complete};
    };
    /** Text of a node; redacted subtrees contribute nothing (they are inputs, so v1 output is
     * unchanged). `content`: textContent. `slotted`: slot-assigned nodes flattened, parts joined
     * with a space. `rendered`: innerText where the browser provides it. */
    const contentText = (el: Element): string => {
        if (redacted(el)) return '';
        let out = '';
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
            {acceptNode: n => n instanceof Element && redacted(n) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT});
        for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeType === Node.TEXT_NODE) out += (n as Text).data;
        return out;
    };
    const slotText = (node: Node): string => {
        if (node instanceof Element && redacted(node)) return '';
        if (node instanceof HTMLSlotElement) { const nodes = node.assignedNodes({flatten: true}); return (nodes.length ? nodes : [...node.childNodes]).map(slotText).join(' '); }
        if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
        return [...node.childNodes].map(slotText).join(' ');
    };
    const textOf = (el: Element, mode: string | undefined): string => {
        if (mode === 'slotted') return collapse(slotText(el));
        if (mode === 'rendered' && el instanceof HTMLElement && !redacted(el)) { const inner = (el as {innerText?: unknown}).innerText; if (typeof inner === 'string') return collapse(inner); }
        return collapse(contentText(el));
    };
    const PROPS = ['value', 'checked', 'disabled', 'readOnly', 'type', 'valid', 'selected', 'open'];
    const propOf = (el: Element, name: string): string | boolean | null => {
        const any = el as unknown as Record<string, unknown>;
        if (name === 'value') return redacted(el) ? null : nativeValue(el);
        if (name === 'valid') { const validity = any.validity as {valid?: unknown} | undefined; return typeof validity?.valid === 'boolean' ? validity.valid : null; }
        const value = any[name];
        return typeof value === 'boolean' || typeof value === 'string' ? value : null;
    };
    const row = (el: Element, fields: readonly string[], attributes: readonly string[] = [], props: readonly string[] = [], maxText = 8192, mode?: string): {row: ReadRow; complete: boolean} => {
        const out: ReadRow = {};
        let complete = true;
        const hidden = redacted(el);
        if (hidden) out.redacted = true;
        if (fields.includes('node')) { const id = handleOf(el); if (id === null) throw new Error('limit'); out.node = id; }
        if (fields.includes('tag')) out.tag = el.localName;
        if (fields.includes('text')) {
            let text = textOf(el, mode);
            if (text.length > maxText) { text = text.slice(0, maxText); complete = false; }
            out.text = text;
        }
        if (fields.includes('attributes')) out.attributes = attributes.map(name => ({name, value: hidden && name.toLowerCase() === 'value' ? null : el.getAttribute(name)}));
        if (fields.includes('props')) out.props = Object.fromEntries(props.filter(p => PROPS.includes(p)).map(p => [p, propOf(el, p)]));
        if (fields.includes('visible')) out.visible = visible(el);
        if (fields.includes('rect')) { const r = el.getBoundingClientRect(); out.rect = {x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height)}; }
        if (fields.includes('focus')) out.focus = focusOf(el);
        return {row: out, complete};
    };
    const fire = (el: Element, name: string) => {
        const event = name === 'blur' ? new FocusEvent('blur') : name === 'focusout' ? new FocusEvent('focusout', {bubbles: true, composed: true}) : new Event(name, {bubbles: true, composed: true});
        el.dispatchEvent(event);
    };
    /** One action on one node; throws only before its effect. */
    const act = (el: Element, action: Action): {performed: boolean; urlChanged: boolean} | string => {
        const before = location.href;
        if ((action.kind === 'type' || action.kind === 'attribute') && redacted(el)) return 'unauthorized-action';
        if (action.kind === 'click') { if (!(el instanceof HTMLElement)) return 'invalid-input'; el.click(); }
        else if (action.kind === 'press') {
            if (!(el instanceof HTMLElement)) return 'invalid-input';
            const r = el.getBoundingClientRect();
            const init = {bubbles: true, composed: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0};
            const Pointer = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
            const pointer = {pointerId: 1, pointerType: 'mouse', isPrimary: true};
            el.dispatchEvent(new Pointer('pointerdown', {...init, ...pointer, buttons: 1}));
            el.dispatchEvent(new MouseEvent('mousedown', {...init, buttons: 1}));
            if (action.until !== 'mousedown') {
                el.dispatchEvent(new Pointer('pointerup', {...init, ...pointer, buttons: 0}));
                el.dispatchEvent(new MouseEvent('mouseup', {...init, buttons: 0}));
                el.dispatchEvent(new MouseEvent('click', {...init, buttons: 0, detail: 1}));
            }
        }
        else if (action.kind === 'type') {
            if (nativeValue(el) === null) return 'invalid-input';
            if (action.focus !== false && el instanceof HTMLElement) el.focus();
            const events = action.events ?? ['input', 'change'];
            if (action.mode === 'native-set') { setValue(el, action.value); for (const e of events) fire(el, e); }
            else {
                setValue(el, '');
                let value = '';
                for (const char of action.value) {
                    el.dispatchEvent(new KeyboardEvent('keydown', {key: char, bubbles: true, composed: true}));
                    el.dispatchEvent(new KeyboardEvent('keypress', {key: char, bubbles: true, composed: true}));
                    value += char; setValue(el, value);
                    if (events.includes('input')) fire(el, 'input');
                    el.dispatchEvent(new KeyboardEvent('keyup', {key: char, bubbles: true, composed: true}));
                }
                if (events.includes('change')) fire(el, 'change');
            }
        } else if (action.kind === 'key') {
            el.dispatchEvent(new KeyboardEvent('keydown', {key: action.key, bubbles: true, composed: true}));
            el.dispatchEvent(new KeyboardEvent('keyup', {key: action.key, bubbles: true, composed: true}));
        } else if (action.kind === 'scroll') { el.scrollIntoView({block: action.block}); }
        else if (action.kind === 'focus') { if (!(el instanceof HTMLElement)) return 'invalid-input'; el.focus(); }
        else if (action.kind === 'attribute') {
            el.setAttribute(action.name, action.value);
            // The fields already there stay withheld even if the page takes them out before the next read.
            if (el.hasAttribute('data-pa-private')) for (const field of [el, ...el.querySelectorAll('input')]) redacted(field);
        }
        else fire(el, action.event);
        return {performed: true, urlChanged: location.href !== before};
    };
    const sha256 = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), b => b.toString(16).padStart(2, '0')).join('');

    if (request.op === 'read') {
        const p = request.params;
        const root = p.root === undefined ? null : nodeOf(p.root);
        if (p.root !== undefined && !root) return fail('stale-handle');
        const found = resolve(p.path, root, p.maxNodes ?? 24000);
        if (!found) return fail('invalid-input');
        const limit = p.limit ?? 500;
        let complete = found.complete && found.nodes.length <= limit;
        const rows: ReadRow[] = [];
        try {
            for (const el of found.nodes.slice(0, limit)) {
                const built = row(el, p.fields, p.attributes, p.props, p.maxText, p.text);
                complete &&= built.complete; rows.push(built.row);
            }
        } catch { return fail('limit'); }
        const result = {rows, total: found.nodes.length, visited: found.nodes.length, complete};
        if (!p.digest) return {ok: true, result};
        const spec = p.digest;
        const charsets: Record<string, RegExp> = {digits: /^[0-9]+$/, alnum: /^[A-Za-z0-9]+$/, printable: /^[\x21-\x7e]+$/};
        return (async (): Promise<PageReply> => {
            for (const [i, el] of found.nodes.slice(0, limit).entries()) {
                const r = rows[i]!;
                if (spec.of === 'text' || spec.of === 'ownText') delete r.text;
                // Redaction applies before any read or hash: no digest and no shape.
                if (redacted(el)) { r.digest = null; continue; }
                let source: string | null, shape: 'absent' | 'valid' | 'invalid' | 'conflict' = 'valid';
                if (spec.of === 'ownText') {
                    // Fixed rule: direct text-node children, each collapsed and trimmed, empty parts dropped.
                    const parts = [...el.childNodes].filter((n): n is Text => n.nodeType === Node.TEXT_NODE).map(n => collapse(n.data)).filter(Boolean);
                    source = parts.length === 1 ? parts[0]! : null;
                    if (parts.length !== 1) shape = parts.length ? 'conflict' : 'absent';
                } else source = spec.of === 'text' ? textOf(el, p.text) : spec.of === 'value' ? nativeValue(el) : el.getAttribute(spec.of.attribute);
                if (source === null && shape === 'valid') shape = 'absent';
                if (source !== null && spec.require && (source.length < spec.require.minLength || source.length > spec.require.maxLength || !charsets[spec.require.charset]!.test(source))) { shape = 'invalid'; source = null; }
                r.digest = source === null ? null : await sha256(spec.salt + '\0' + source);
                if (spec.require || spec.of === 'ownText') r.shape = shape;
            }
            return {ok: true, result};
        })();
    }
    if (request.op === 'act') {
        const el = nodeOf(request.params.node);
        if (!el) return fail('stale-handle');
        const done = act(el, request.params.action);
        return typeof done === 'string' ? fail(done) : {ok: true, result: done};
    }
    if (request.op === 'tag') {
        const el = nodeOf(request.node);
        if (!el) return fail('stale-handle');
        if (request.compare && redacted(el)) return fail('unauthorized-action');
        el.setAttribute('data-pa-primitive', request.tag);
        return {ok: true, result: true};
    }
    if (request.op === 'batch') {
        const registers = new Map<string, Element[]>();
        const results: unknown[] = [];
        let effects = 0, rows = 0;
        const steps = request.params.steps;
        const stop = (index: number, label: string): PageReply => ({ok: true, result: {results, stoppedAt: index, label, effects}});
        for (const [index, step] of steps.entries()) {
            try {
                if (step.op === 'find') {
                    let root: Element | null = null;
                    if (step.root !== undefined) { root = registers.get(step.root)?.[0] ?? nodeOf(step.root); if (!root) return stop(index, 'root-missing'); }
                    const found = resolve(step.path, root, step.limit ?? 500);
                    if (!found) return fail('invalid-input', effects);
                    if (!registers.has(step.into) && registers.size >= 16) return fail('limit', effects);
                    registers.set(step.into, found.nodes.slice(0, step.limit ?? 500));
                    results.push({op: 'find', count: found.nodes.length});
                } else if (step.op === 'expect') {
                    const nodes = registers.get(step.reg) ?? [];
                    if (step.count !== undefined && nodes.length !== step.count) return stop(index, step.label);
                    const checks = step.attr || step.prop || step.focus || step.visible !== undefined || step.sameAs;
                    if (checks) {
                        if (nodes.length !== 1) return stop(index, step.label);
                        const el = nodes[0]!;
                        if (step.prop && step.prop.name === 'value' && redacted(el)) return fail('unauthorized-action', effects);
                        if (step.attr) {
                            const value = el.getAttribute(step.attr.name);
                            if (step.attr.name.toLowerCase() === 'value' && redacted(el) && step.attr.equals !== undefined) return fail('unauthorized-action', effects);
                            if (step.attr.present !== undefined && (value !== null) !== step.attr.present) return stop(index, step.label);
                            if (step.attr.equals !== undefined && value !== step.attr.equals) return stop(index, step.label);
                        }
                        if (step.prop && propOf(el, step.prop.name) !== step.prop.equals) return stop(index, step.label);
                        if (step.focus) { const f = focusOf(el); if (step.focus.document !== undefined && f.document !== step.focus.document || step.focus.active !== undefined && f.active !== step.focus.active) return stop(index, step.label); }
                        if (step.visible !== undefined && visible(el) !== step.visible) return stop(index, step.label);
                        if (step.sameAs) { const mark = own.marks.get(step.sameAs); if (!mark || mark.node !== el) return stop(index, step.label); }
                    }
                    results.push({op: 'expect', ok: true});
                } else if (step.op === 'read') {
                    const nodes = registers.get(step.reg) ?? [];
                    if (rows + nodes.length > 500) return fail('limit', effects);
                    rows += nodes.length;
                    results.push({op: 'read', rows: nodes.map(el => row(el, step.fields, step.attributes, step.props, 8192, step.text).row)});
                } else if (step.op === 'act') {
                    const nodes = registers.get(step.reg) ?? [];
                    if (nodes.length !== 1 || !nodes[0]!.isConnected) return stop(index, 'act-target');
                    const done = act(nodes[0]!, step.action);
                    if (typeof done === 'string') return fail(done, effects);
                    effects++;
                    results.push({op: 'act', ...done});
                } else if (step.op === 'mark.set') {
                    const nodes = registers.get(step.reg) ?? [];
                    if (nodes.length !== 1) return stop(index, 'mark-target');
                    if (!own.marks.has(step.name) && own.marks.size >= 32) return fail('limit', effects);
                    own.marks.set(step.name, {node: nodes[0]!, value: step.value ?? null});
                    results.push({op: 'mark.set', ok: true});
                } else {
                    const mark = own.marks.get(step.name);
                    if (mark) registers.set(step.into, [mark.node]); else registers.set(step.into, []);
                    results.push({op: 'mark.get', present: !!mark, connected: !!mark?.node.isConnected, value: mark?.value ?? null});
                }
            } catch { return effects ? fail('effect-unknown', effects) : stop(index, 'step-error'); }
        }
        return {ok: true, result: {results, stoppedAt: null, label: null, effects}};
    }

    // ---------- credentials: mechanical facts, fill, submit, clear ----------
    const targetsOf = (t: {username?: string; password?: string; submit?: string}) => {
        const password = t.password === undefined ? undefined : nodeOf(t.password), username = t.username === undefined ? undefined : nodeOf(t.username),
            submit = t.submit === undefined ? undefined : nodeOf(t.submit);
        if (password === null || username === null || submit === null || (!password && !username)) return null;
        const primary = (password ?? username)!;
        return {password, username, submit, primary, fields: [password, username].filter((x): x is Element => !!x)};
    };
    const originOf = (raw: string | null, base: string): string | null => { try { return new URL(raw || base, base).origin; } catch { return null; } };
    const targetFacts = (el: Element) => ({tag: el.localName, type: (el.getAttribute('type') ?? '').toLowerCase(), autocomplete: (el.getAttribute('autocomplete') ?? '').toLowerCase(),
        inForm: !!(el as HTMLInputElement).form});
    const factsOf = (t: {password?: Element; username?: Element; submit?: Element; primary: Element}, mode: string, submit: string, world: string, check: CredentialFacts["check"]): CredentialFacts => {
        const form = (t.primary as HTMLInputElement).form ?? null;
        const base = document.baseURI;
        const submitter = t.submit ?? null;
        const formAction = form ? form.getAttribute('action') : null;
        const formaction = submitter ? submitter.getAttribute('formaction') : null;
        return {
            origin: location.origin, top: window === window.top, world: world as 'ISOLATED', mode: mode as 'native-set', submit: submit as 'click',
            username: t.username ? targetFacts(t.username) : null, password: t.password ? targetFacts(t.password) : null,
            submitTarget: submitter ? {...targetFacts(submitter), sameForm: !!form && (submitter as HTMLInputElement).form === form} : null,
            form: {present: !!form, actionOrigin: form ? originOf(formAction, base) : null, method: form ? (form.getAttribute('method') ?? 'get').toLowerCase() : '',
                target: form ? (form.getAttribute('target') ?? '') : '', baseOrigin: originOf(null, base) ?? ''},
            destination: originOf(formaction || formAction, base) ?? '',
            check,
        };
    };
    /** The browser's own rule for a click on the submit target; an unknown value is GET. */
    const submitMethodOf = (submitter: Element | undefined): FormMethod | null => {
        const form = (submitter as HTMLInputElement | undefined)?.form;
        if (!form) return null;
        const method = (submitter!.getAttribute('formmethod') ?? form.getAttribute('method') ?? '').toLowerCase();
        return method === 'post' || method === 'dialog' ? method : 'get';
    };
    const canonical = (value: unknown): string => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
        : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical((value as Record<string, unknown>)[k])).join(',') + '}' : JSON.stringify(value);
    if (request.op === 'cred.prepare') {
        const p = request.params, t = targetsOf(p.targets);
        if (!t) return fail('stale-handle');
        if (t.password && (!isInput(t.password) || t.password.type !== 'password')) return fail('unauthorized-action');
        if (t.username && (!isInput(t.username) || t.username.type === 'password')) return fail('unauthorized-action');
        for (const el of t.fields) { store.redacted.add(el); own.prepared.add(el); }
        const facts = factsOf(t, p.mode, p.submit, p.world, p.check ?? null);
        return {ok: true, result: {facts, canonical: canonical(facts), submitMethod: submitMethodOf(t.submit)}};
    }
    if (request.op === 'cred.clear') {
        const fields = request.nodes.map(nodeOf);
        if (fields.some(el => !el)) return fail('stale-handle');
        if (fields.some(el => !own.prepared.has(el!))) return fail('unauthorized-action');
        for (const el of fields) setValue(el!, '');
        return {ok: true, result: {cleared: true}};
    }
    if (request.op === 'cred.fill') {
        const t = targetsOf(request.targets);
        const parsed = JSON.parse(request.facts) as CredentialFacts;
        const same = () => !!t && t.fields.every(el => el.isConnected && !(el as HTMLInputElement).disabled && !(el as HTMLInputElement).readOnly) && (!t.submit || t.submit.isConnected) && submitMethodOf(t.submit) === request.submitMethod &&
            canonical(factsOf(t, parsed.mode, parsed.submit, parsed.world, parsed.check)) === request.facts;
        const clear = () => { if (t) for (const el of t.fields) setValue(el, ''); };
        if (request.phase === 'clear') {
            // Only what this fill wrote. `unsent`: each field on its own, so that a replaced button or a
            // detached field does not keep the value.
            const fields = request.unsent ? [request.targets.password, request.targets.username].map(id => id === undefined ? undefined : own.nodes.get(id)) : t?.fields ?? [];
            for (const el of fields) if (el && (request.wrote || own.written.get(el) === request.fill)) setValue(el, '');
            return {ok: true, result: 'cleared'};
        }
        if (!t || !same()) return {ok: true, result: 'changed'};
        for (const el of t.fields) store.redacted.add(el);
        if (request.phase === 'tag') {
            if (t.password) t.password.setAttribute('data-pa-primitive', request.tag + '-p');
            if (t.username) t.username.setAttribute('data-pa-primitive', request.tag + '-u');
            return {ok: true, result: 'tagged'};
        }
        if (request.phase === 'verify') {
            // K3, the fill boundary after a MAIN fill: the authorized nodes, and only they, took the
            // tag and the value, and their facts still match.
            const secret = request.secret, tag = request.tag ?? '';
            const leftover = tag !== '' && document.querySelector(`[data-pa-primitive^="${tag}-"]`) !== null;
            const holds = !!secret && (!t.password || nativeValue(t.password) === secret.password) && (!t.username || nativeValue(t.username) === secret.username);
            if (leftover || !holds || !same()) { for (const el of document.querySelectorAll(`[data-pa-primitive^="${tag}-"]`)) el.removeAttribute('data-pa-primitive'); clear(); return {ok: true, result: 'changed'}; }
            return {ok: true, result: 'verified'};
        }
        const typeInto = (el: Element, value: string) => {
            if (el instanceof HTMLElement) el.focus();
            own.written.set(el, request.fill);
            const events = request.events ?? ['input', 'change'];
            if (parsed.mode === 'native-set') { setValue(el, value); for (const name of events) fire(el, name); return; }
            let typed = ''; setValue(el, '');
            for (const char of value) {
                el.dispatchEvent(new KeyboardEvent('keydown', {key: char, bubbles: true, composed: true}));
                typed += char; setValue(el, typed); if (events.includes('input')) fire(el, 'input');
                el.dispatchEvent(new KeyboardEvent('keyup', {key: char, bubbles: true, composed: true}));
            }
            for (const name of events) if (name !== 'input') fire(el, name);
        };
        if (request.phase === 'fill' || request.phase === 'fill-submit') {
            const secret = request.secret;
            // The secret matches the prepared targets exactly: one value per target, none extra.
            if (!secret || !!t.password !== (typeof secret.password === 'string' && secret.password !== '') || !!t.username !== (typeof secret.username === 'string')) return {ok: true, result: 'changed'};
            if (t.username) typeInto(t.username, secret.username!);
            if (t.password) typeInto(t.password, secret.password!);
            const filled = (!t.password || nativeValue(t.password) === secret.password) && (!t.username || nativeValue(t.username) === secret.username);
            if (!filled || !same()) { clear(); return {ok: true, result: 'not-filled'}; }
            if (request.phase === 'fill') return {ok: true, result: 'filled'};
        }
        // submit (alone, or after an ISOLATED fill in the same invocation)
        if (!same()) { clear(); return {ok: true, result: 'changed'}; }
        if (parsed.submit === 'none' || !t.submit) return {ok: true, result: 'filled'};
        if (!(t.submit instanceof HTMLElement)) { clear(); return {ok: true, result: 'changed'}; }
        t.submit.click();
        return {ok: true, result: 'dispatched'};
    }
    return fail('invalid-input');
}
