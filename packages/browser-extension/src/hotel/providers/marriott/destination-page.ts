import type { MarriottPublicSelection } from './protocol.js';
import type { MarriottNativeSearchPageResult, MarriottNativeSelectionReason, MarriottNativeSelectionEvidence } from './destination-contract.js';
import type { MarriottDestinationEvidence, MarriottDestinationDiagnostic, MarriottDestinationDiagnosticStage, MarriottDestinationDiagnosticReason } from './destination-contract.js';
// Serialized alone into the isolated world. Only ordinary DOM APIs are used;
// these local guards intentionally do not depend on module scope.
export function marriottDestinationPage(destination: string, pinnedHref: string, operationDeadline: number, mode: 'submit', optionLabel: string): Promise<MarriottNativeSearchPageResult>;
export function marriottDestinationPage(destination: string, pinnedHref: string, operationDeadline: number, mode: 'public-select'): Promise<MarriottPublicSelection>;
export async function marriottDestinationPage(destination: string, pinnedHref: string, operationDeadline: number, mode: 'submit' | 'public-select', optionLabel = ''): Promise<any> {
    let choices: string[] = [], resolvedLabel: string | null = null, searchText = destination;
    let stage: MarriottDestinationDiagnosticStage = 'pre-fill-pin';
    const result = (outcome: MarriottNativeSearchPageResult['outcome'] | 'selection-verified' | 'selection-unverified' | 'submission-acknowledged', evidence: MarriottDestinationEvidence | null = null, diagnostic: MarriottDestinationDiagnostic | null = null, selectionReason: MarriottNativeSelectionReason | null = null, selectionEvidence: MarriottNativeSelectionEvidence | null = null): any => mode === 'public-select' ? { outcome, diagnostic, selectionReason, selectionEvidence, optionLabel: resolvedLabel, choices: outcome === 'selection-unverified' || outcome === 'selection-verified' ? choices : [] } : { outcome, diagnostic, selectionReason, selectionEvidence };
    const unverified = (reason: MarriottNativeSelectionReason, evidence: MarriottNativeSelectionEvidence | null = null) => result('selection-unverified', null, null, reason, evidence);
    const postClick = (reason: MarriottNativeSelectionEvidence['reason'], acceptedDestination: string | null = null) => unverified('post-click', { reason, acceptedDestination });
    const changed = (reason: MarriottDestinationDiagnosticReason) => result('site-changed', null, { stage, reason });
    class DestinationFailure extends Error {
        constructor(readonly reason: MarriottDestinationDiagnosticReason) { super('destination-unavailable'); }
    }
    // Export redaction intentionally remains stricter than internal context tests.
    // A public component identifier or provider brand alone is not account context.
    const privateText = /[\x00-\x1f\x7f]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|\d{7,}|account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?in|log[\s_-]?in|member|loyalty|bonvoy|worldofhyatt|confirmation|payment|receipt|recent|history|saved/i;
    const accountContext = /[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?(?:in|out)|log[\s_-]?(?:in|out)|register|enroll|member|loyalty|confirmation|payment|receipt|checkout/i;
    const historyContext = /recent|history|saved/i;
    const safe = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= max && !privateText.test(value) && !/[<>]|https?:\/\//i.test(value);
    const safeId = (value: unknown): value is string => safe(value, 128) && /^[A-Za-z0-9_:.-]+$/.test(value);
    const attr = (element: Element, name: string) => element.getAttribute(name);
    const root = document.documentElement;
    const pinReason = (): MarriottDestinationDiagnosticReason | null => location.origin !== 'https://www.marriott.com' ? 'origin-mismatch' : location.href !== pinnedHref ? 'url-changed' : document.documentElement !== root ? 'document-changed' : null;
    const skipped = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'IFRAME', 'TEXTAREA']);
    type ContextReason = 'context-account' | 'context-history' | 'context-footer' | 'context-auth-form' | 'context-sensitive-control' | 'context-oversized' | 'ancestor-limit';
    let visibility = new Map<Element, boolean>(), metadataPrivacy = new Map<Element, ContextReason | null>();
    function walk(start: Node, limit: number, visit: (node: Node) => boolean): boolean {
        const pending: {
            node: Node;
            siblings: boolean;
        }[] = [{ node: start, siblings: false }];
        let count = 0;
        while (pending.length) {
            const { node, siblings } = pending.pop()!;
            if (++count > limit)
                return false;
            if (siblings && node.nextSibling)
                pending.push({ node: node.nextSibling, siblings: true });
            if (visit(node) && node.firstChild)
                pending.push({ node: node.firstChild, siblings: true });
        }
        return true;
    }
    function visible(element: Element): boolean {
        const cached = visibility.get(element);
        if (cached !== undefined)
            return cached;
        const finish = (value: boolean) => { visibility.set(element, value); return value; };
        if (element.getClientRects().length === 0)
            return finish(false);
        let current: Element | null = element, depth = 0;
        while (current) {
            if (++depth > 64)
                throw new DestinationFailure('ancestor-limit');
            if (current.hasAttribute('hidden') || attr(current, 'aria-hidden') === 'true')
                return finish(false);
            const style = getComputedStyle(current);
            if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.opacity === '0')
                return finish(false);
            current = current.parentElement;
        }
        return finish(true);
    }
    function privateMetadata(element: Element): ContextReason | null {
        const cached = metadataPrivacy.get(element);
        if (cached !== undefined)
            return cached;
        const finish = (value: ContextReason | null) => { metadataPrivacy.set(element, value); return value; };
        if (element.tagName === 'FOOTER')
            return finish('context-footer');
        for (const name of ['id', 'name', 'role', 'data-testid', 'aria-label', 'autocomplete', ...(element.tagName === 'FORM' ? ['action'] : [])]) {
            const raw = attr(element, name);
            if (!raw)
                continue;
            if (raw.length > 512)
                return finish('context-oversized');
            if (accountContext.test(raw) || name === 'action' && /reservation/i.test(raw))
                return finish('context-account');
            if (historyContext.test(raw))
                return finish('context-history');
        }
        // Classes are optional context hints. Ignore oversized lists; required native
        // form/control checks and explicit metadata still apply independently.
        const classes = attr(element, 'class') ?? '';
        if (classes.length <= 2048) {
            if (/(?:^|[\s_-])(?:account|profile|password|credential|login|signin|member|loyalty|payment)(?:$|[\s_-])/i.test(classes))
                return finish('context-account');
            if (/(?:^|[\s_-])(?:recent|history|saved)(?:$|[\s_-])/i.test(classes))
                return finish('context-history');
        }
        if (element.tagName.includes('-')) {
            if (accountContext.test(element.tagName))
                return finish('context-account');
            if (historyContext.test(element.tagName))
                return finish('context-history');
        }
        return finish(null);
    }
    function sensitive(element: Element): boolean {
        if (!['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(element.tagName))
            return false;
        const type = (attr(element, 'type') ?? '').toLowerCase(), autocomplete = attr(element, 'autocomplete') ?? '';
        return ['password', 'email'].includes(type) || autocomplete.length > 256 || autocomplete.split(/\s+/).some(token => /^(?:cc-.*|current-password|new-password|one-time-code|username|email)$/i.test(token));
    }
    function scan() {
        // Each poll receives fresh caches so hydration and visibility changes count.
        visibility = new Map();
        metadataPrivacy = new Map();
        const elements: Element[] = [], ids = new Map<string, Element[]>(), authForms = new Set<Element>(), sensitiveControls: Element[] = [];
        if (!root || !walk(root, 24000, node => {
            if (node.nodeType !== 1)
                return true;
            const element = node as Element;
            elements.push(element);
            const id = attr(element, 'id');
            if (id && id.length <= 128) {
                const matches = ids.get(id) ?? [];
                matches.push(element);
                ids.set(id, matches);
            }
            if (sensitive(element)) {
                sensitiveControls.push(element);
                const form = (element as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement).form;
                if (form)
                    authForms.add(form);
            }
            return !skipped.has(element.tagName);
        }))
            throw new DestinationFailure('dom-limit');
        const contexts = new Map<Element, ContextReason | null>();
        const contextReason = (element: Element): ContextReason | null => {
            const cached = contexts.get(element);
            if (cached !== undefined)
                return cached;
            const finish = (value: ContextReason | null) => { contexts.set(element, value); return value; };
            if (['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(element.tagName)) {
                const form = (element as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement).form;
                if (form) {
                    if (authForms.has(form))
                        return finish('context-auth-form');
                    const reason = privateMetadata(form);
                    if (reason)
                        return finish(reason);
                }
            }
            let current: Element | null = element, depth = 0;
            while (current) {
                if (++depth > 64)
                    return finish('ancestor-limit');
                if (authForms.has(current))
                    return finish('context-auth-form');
                const reason = privateMetadata(current);
                if (reason)
                    return finish(reason);
                if (sensitive(current))
                    return finish('context-sensitive-control');
                current = current.parentElement;
            }
            return finish(null);
        };
        const publicContext = (element: Element) => contextReason(element) === null;
        const publicContainer = (element: Element) => publicContext(element) && !sensitiveControls.some(control => element.contains(control));
        const label = (element: Element, max: number, checkContext = true): string | null => {
            let raw = '', overflow = false;
            const complete = walk(element, 96, node => {
                if (node.nodeType === 1) {
                    const child = node as Element;
                    return !skipped.has(child.tagName) && !['INPUT', 'SELECT'].includes(child.tagName) && visible(child) && (!checkContext || publicContext(child));
                }
                if (node.nodeType === 3) {
                    const text = node.nodeValue ?? '';
                    if (text.length > 512 - raw.length)
                        overflow = true;
                    else if (!overflow)
                        raw += text;
                }
                return !overflow;
            });
            const text = raw.replace(/\s+/g, ' ').trim();
            return complete && !overflow && safe(text, max) ? text : null;
        };
        let refusal: MarriottNativeSearchPageResult['outcome'] | null = null, markers = 0;
        for (const element of elements) {
            if (!['H1', 'H2', 'H3'].includes(element.tagName) && attr(element, 'role') !== 'alert')
                continue;
            if (++markers > 80)
                throw new DestinationFailure('refusal-marker-limit');
            if (!visible(element))
                continue;
            const text = label(element, 240, false);
            if (!text)
                continue;
            if (/^(?:access denied|forbidden|request (?:was )?(?:blocked|rejected)|you (?:do not|don't) have permission to access(?: this (?:page|site|server))?)[.!]?$/i.test(text))
                refusal = 'access-denied';
            else if (/^(?:verify (?:that )?you are (?:a )?human|please verify (?:that )?you are (?:a )?human|verify your identity|security (?:check|verification)|are you a robot\?|checking your browser(?: before accessing)?|complete the (?:captcha|security check))[.!]?$/i.test(text) && refusal !== 'access-denied')
                refusal = 'challenge';
            else if (/^(?:(?:429\s*[-:]?\s*)?too many requests|rate limit(?:ed| exceeded)?|you (?:have |are )?(?:sent|sending|making) too many requests)[.!]?$/i.test(text) && !refusal)
                refusal = 'rate-limited';
        }
        return { elements, ids, publicContext, contextReason, publicContainer, label, refusal };
    }
    // Selection reads only the observed public control contract. Reacquisition
    // never enters the one-time focus/setter/event sequence below.
    function unavailableInputReason(element: HTMLInputElement): MarriottDestinationDiagnosticReason | null {
        // Preserve native disabled priority when multiple states are present. These
        // are diagnostics only: none of the unavailable states may be clicked or filled.
        if (element.matches(':disabled'))
            return 'input-disabled';
        if (element.hasAttribute('readonly'))
            return 'input-readonly';
        if (attr(element, 'aria-disabled') === 'true')
            return 'input-aria-disabled';
        return null;
    }
    const destinationInputName = (element: HTMLInputElement, allowChooser = false) => attr(element, 'name') === 'input-text-Destination' || allowChooser && attr(element, 'name') === 'input-text-Destination ';
    function selectInput(current: ReturnType<typeof scan>, allowChooser = false) {
        const inputs: HTMLInputElement[] = [];
        let unavailable: MarriottDestinationDiagnosticReason = 'input-missing', invalid: MarriottDestinationDiagnosticReason | null = null;
        for (const element of current.elements) {
            if (!(element instanceof HTMLInputElement) || !destinationInputName(element, allowChooser))
                continue;
            if ((attr(element, 'type') ?? 'text').toLowerCase() !== 'text') {
                invalid = 'input-changed';
                continue;
            }
            const reason = unavailableInputReason(element);
            if (reason) {
                unavailable = reason;
                continue;
            }
            if (!visible(element)) {
                unavailable = 'input-hidden';
                continue;
            }
            const exclusion = current.contextReason(element);
            if (exclusion) {
                invalid = exclusion;
                continue;
            }
            inputs.push(element);
        }
        if (inputs.length > 1)
            return { input: undefined, reason: 'input-ambiguous' as const, terminal: true };
        if (inputs.length === 1)
            return { input: inputs[0], reason: null, terminal: false };
        return { input: undefined, reason: invalid ?? unavailable, terminal: invalid !== null };
    }
    function readonlyOpener(current: ReturnType<typeof scan>): HTMLInputElement | undefined {
        const candidates: HTMLInputElement[] = [];
        for (const element of current.elements) {
            if (!(element instanceof HTMLInputElement) || attr(element, 'name') !== 'input-text-Destination' || (attr(element, 'type') ?? 'text').toLowerCase() !== 'text' || !element.hasAttribute('readonly'))
                continue;
            if (element.matches(':disabled') || attr(element, 'aria-disabled') === 'true' || !visible(element) || current.contextReason(element) !== null)
                continue;
            candidates.push(element);
        }
        return candidates.length === 1 ? candidates[0] : undefined;
    }
    const enabled = (element: Element) => !element.matches(':disabled') && !element.hasAttribute('readonly') && attr(element, 'aria-disabled') !== 'true';
    type CandidateDescriptor = Omit<MarriottDestinationEvidence['candidates'][number], 'relation' | 'appeared'>;
    const candidateKey = (candidate: CandidateDescriptor) => JSON.stringify([candidate.tag, candidate.role, candidate.id, candidate.label, candidate.affordance]);
    const idOf = (current: ReturnType<typeof scan>, element: Element) => { const id = attr(element, 'id'); return safeId(id) && current.ids.get(id)?.length === 1 ? id : null; };
    function labelOf(current: ReturnType<typeof scan>, element: Element) {
        for (const name of ['aria-label', 'placeholder', 'title']) {
            const value = attr(element, name);
            if (value !== null) {
                if (value.length <= 128 && !privateText.test(value) && /^\s*$/.test(value))
                    continue;
                return safe(value, 160) ? value : null;
            }
        }
        return element.tagName === 'INPUT' ? null : current.label(element, 160);
    }
    function descriptor(current: ReturnType<typeof scan>, element: Element): CandidateDescriptor | null {
        if (skipped.has(element.tagName) || !current.publicContext(element) || !visible(element) || !enabled(element))
            return null;
        const tag = element.tagName.toLowerCase(), role = attr(element, 'role');
        if (!['input', 'button', 'a', 'li', 'div', 'span', 'option'].includes(tag) || role !== null && !['option', 'button', 'link', 'menuitem'].includes(role))
            return null;
        const affordance = tag === 'option' || role === 'option' ? 'option' : tag === 'button' || role === 'button' || tag === 'input' && ['button', 'submit', 'reset'].includes((attr(element, 'type') ?? '').toLowerCase()) ? 'button' : tag === 'a' && element.hasAttribute('href') || role === 'link' ? 'link' : null;
        if (!affordance)
            return null;
        // Keep catalog-wide privacy even when the catalog is not declared by ARIA.
        // An unrelated sensitive control elsewhere in BODY/MAIN does not exclude it.
        let ancestor: Element | null = element, depth = 0;
        while (ancestor) {
            if (++depth > 64)
                throw new DestinationFailure('ancestor-limit');
            if ((attr(ancestor, 'role') === 'listbox' || ancestor.tagName === 'DATALIST') && !current.publicContainer(ancestor))
                return null;
            ancestor = ancestor.parentElement;
        }
        const label = labelOf(current, element);
        if (!label)
            return null;
        return { tag: tag as CandidateDescriptor['tag'], role: role as CandidateDescriptor['role'], id: idOf(current, element), label, affordance };
    }
    function baseline(current: ReturnType<typeof scan>): Set<string> {
        const keys = new Set<string>();
        for (const element of current.elements) {
            const row = descriptor(current, element);
            if (!row)
                continue;
            keys.add(candidateKey(row));
            if (keys.size > 2048)
                throw new DestinationFailure('baseline-limit');
        }
        return keys;
    }
    function inspect(current: ReturnType<typeof scan>, input: HTMLInputElement, before: Set<string> | null, allowChooser = false): MarriottDestinationEvidence {
        const evidence: MarriottDestinationEvidence = { relationships: [], options: [], scopeStatus: 'unresolved', catalogCount: 0, formControls: [], candidates: [] };
        const owners: {
            element: Element;
            owner: 'input' | 'combobox';
        }[] = [{ element: input, owner: 'input' }];
        let ancestor = input.parentElement, depth = 0;
        while (ancestor && ++depth <= 8) {
            if (attr(ancestor, 'role') === 'combobox') {
                if (!ancestor.tagName.includes('-') && current.publicContainer(ancestor) && visible(ancestor))
                    owners.push({ element: ancestor, owner: 'combobox' });
                break;
            }
            ancestor = ancestor.parentElement;
        }
        const catalogs = new Set<Element>();
        for (const { element, owner } of owners)
            for (const attribute of ['aria-controls', 'aria-owns', 'aria-activedescendant', 'list'] as const) {
                if (owner === 'combobox' && attribute === 'list')
                    continue;
                const raw = attr(element, attribute);
                if (raw === null)
                    continue;
                const refs = raw.trim().split(/\s+/);
                if (raw.length > 1031 || refs.length > 8 || !refs.every(safeId) || new Set(refs).size !== refs.length || ['list', 'aria-activedescendant'].includes(attribute) && refs.length !== 1) {
                    evidence.relationships.push({ owner, attribute, status: 'malformed', ids: [] });
                    continue;
                }
                const resolved: Element[] = [];
                let unresolved = false, excluded = false, mismatched = false;
                for (const ref of refs) {
                    const matches = current.ids.get(ref);
                    if (matches?.length !== 1) {
                        unresolved = true;
                        continue;
                    }
                    let target = matches[0]!;
                    if (!current.publicContainer(target)) {
                        excluded = true;
                        continue;
                    }
                    if (attribute === 'aria-activedescendant') {
                        if (attr(target, 'role') !== 'option') {
                            mismatched = true;
                            continue;
                        }
                        let parent = target.parentElement, n = 0;
                        while (parent && ++n <= 8 && attr(parent, 'role') !== 'listbox')
                            parent = parent.parentElement;
                        if (!parent || n > 8) {
                            mismatched = true;
                            continue;
                        }
                        if (!current.publicContainer(parent)) {
                            excluded = true;
                            continue;
                        }
                        target = parent;
                    }
                    else if (attribute === 'list' ? target.tagName !== 'DATALIST' : attr(target, 'role') !== 'listbox') {
                        mismatched = true;
                        continue;
                    }
                    resolved.push(target);
                }
                const status = excluded ? 'excluded' : unresolved ? 'unresolved' : mismatched ? 'mismatched' : 'resolved';
                evidence.relationships.push({ owner, attribute, status, ids: excluded ? [] : refs });
                if (status === 'resolved')
                    for (const target of resolved)
                        catalogs.add(target);
            }
        evidence.catalogCount = catalogs.size;
        const seenCandidates = new Set<string>();
        const candidate = (element: Element, relation: MarriottDestinationEvidence['candidates'][number]['relation']) => {
            if (evidence.candidates.length >= 12)
                return;
            const row = descriptor(current, element);
            if (!row)
                return;
            const key = candidateKey(row), appeared = before !== null && !before.has(key);
            if (seenCandidates.has(key) || relation === 'document-appeared' && !appeared)
                return;
            seenCandidates.add(key);
            evidence.candidates.push({ ...row, relation, appeared });
        };
        // New eligible document descriptors get the output allowance first. The
        // pre-fill baseline is independent of both declared containers and this cap.
        if (before)
            for (const element of current.elements)
                candidate(element, 'document-appeared');
        for (const catalog of catalogs) {
            if (!walk(catalog, 2048, node => {
                if (node.nodeType !== 1)
                    return true;
                const element = node as Element;
                if (skipped.has(element.tagName) || !current.publicContext(element) || !visible(element))
                    return false;
                if (element !== catalog && (attr(element, 'role') === 'listbox' || element.tagName === 'DATALIST'))
                    return false;
                candidate(element, 'aria-target');
                if (catalog.tagName === 'DATALIST' ? element.tagName === 'OPTION' : attr(element, 'role') === 'option') {
                    const id = idOf(current, element);
                    if (catalogs.size === 1 && evidence.options.length < 12 && id) {
                        const label = current.label(element, 160);
                        if (label)
                            evidence.options.push({ id, label });
                    }
                    return false;
                }
                return true;
            }))
                throw new DestinationFailure('catalog-limit');
        }
        // The known Find Hotels control anchors a small native booking context. A
        // form association or a matching city label alone never establishes scope.
        ancestor = input.parentElement;
        depth = 0;
        while (ancestor && ++depth <= 8) {
            if (['BODY', 'HTML'].includes(ancestor.tagName))
                break;
            if (ancestor.tagName.includes('-')) {
                ancestor = ancestor.parentElement;
                continue;
            }
            const elements: Element[] = [];
            let controls = 0, tooLarge = false;
            const complete = walk(ancestor, 24000, node => {
                if (node.nodeType !== 1)
                    return true;
                const element = node as Element;
                if (elements.length >= 400) {
                    tooLarge = true;
                    return false;
                }
                elements.push(element);
                if (['INPUT', 'BUTTON', 'SELECT', 'TEXTAREA'].includes(element.tagName) && ++controls > 24)
                    tooLarge = true;
                return !tooLarge && !skipped.has(element.tagName);
            });
            if (!complete || tooLarge) {
                evidence.scopeStatus = 'too-large';
                break;
            }
            const submits = elements.filter(element => element.tagName === 'BUTTON' && enabled(element) && visible(element) && current.publicContext(element) && labelOf(current, element)?.replace(/\s+/g, ' ').trim() === 'Find Hotels');
            if (submits.length) {
                if (!current.publicContainer(ancestor)) {
                    evidence.scopeStatus = 'excluded';
                    break;
                }
                if (submits.length !== 1 || selectInput({ ...current, elements }, allowChooser).input !== input) {
                    evidence.scopeStatus = 'ambiguous';
                    break;
                }
                evidence.scopeStatus = 'captured';
                const dates = elements.filter(element => element instanceof HTMLInputElement && (attr(element, 'type') ?? 'text').toLowerCase() === 'text' && enabled(element) && visible(element) && current.publicContext(element) && labelOf(current, element) === 'date-picker');
                const formControl = (element: Element, kind: MarriottDestinationEvidence['formControls'][number]['kind']) => {
                    const role = attr(element, 'role');
                    if (role !== null && !(kind === 'submit' ? ['button'] : ['textbox', 'searchbox', 'combobox']).includes(role))
                        return;
                    evidence.formControls.push({ kind, tag: kind === 'submit' ? 'button' : 'input', role: role as MarriottDestinationEvidence['formControls'][number]['role'], id: idOf(current, element), label: labelOf(current, element) });
                };
                formControl(input, 'destination');
                if (dates.length === 1)
                    formControl(dates[0]!, 'date-opener');
                formControl(submits[0]!, 'submit');
                const knownControls = new Set<Element>([input, ...dates, ...submits]);
                for (const element of elements)
                    if (!knownControls.has(element) && !skipped.has(element.tagName) && current.publicContext(element) && visible(element))
                        candidate(element, 'scope-descendant');
                break;
            }
            ancestor = ancestor.parentElement;
        }
        if (new TextEncoder().encode(JSON.stringify(evidence)).byteLength > 23 * 1024)
            throw new DestinationFailure('evidence-limit');
        return evidence;
    }
    try {
        let guard = pinReason();
        if (guard)
            return changed(guard);
        if (!['submit', 'public-select'].includes(mode) || !safe(destination, 120) || mode === 'submit' && !safe(optionLabel, 160) || !Number.isSafeInteger(operationDeadline) || Date.now() >= operationDeadline)
            return changed('invalid-input');
        if (mode === 'public-select') {
            const first = destination.split(',')[0]!.trim();
            if (safe(first, 120))
                searchText = first;
        }
        if (mode === 'submit') {
            stage = 'catalog-read';
            const readinessDeadline = Math.min(operationDeadline, Date.now() + 2000);
            const normalize = (value: string) => value.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
            while (true) {
                guard = pinReason();
                if (guard)
                    return changed(guard);
                const current = scan();
                if (current.refusal)
                    return result(current.refusal);
                // Visible disabled copies still make public submission ambiguous. Excluded
                // context is checked before reading a candidate's public label.
                const buttons = current.elements.filter(element => element instanceof HTMLButtonElement && visible(element) && current.publicContext(element) && labelOf(current, element)?.replace(/\s+/g, ' ').trim() === 'Find Hotels');
                if (buttons.length > 1)
                    return changed('input-ambiguous');
                const button = buttons[0] as HTMLButtonElement | undefined;
                if (button) {
                    if (button.form && !current.publicContainer(button.form) || !button.parentElement || !current.publicContainer(button.parentElement))
                        return changed('context-auth-form');
                    // Known action/privacy rejection is terminal even when readiness is missing.
                    const action = attr(button, 'formaction');
                    for (const raw of [action, button.form ? attr(button.form, 'action') : null]) {
                        if (raw === null || raw === '')
                            continue;
                        if (raw.length > 512 || accountContext.test(raw) || /reservation/i.test(raw))
                            return changed('context-account');
                        try {
                            const url = new URL(raw, pinnedHref);
                            if (url.origin !== 'https://www.marriott.com' || url.username || url.password || accountContext.test(decodeURIComponent(url.pathname)) || /reservation/i.test(decodeURIComponent(url.pathname)))
                                return changed('context-account');
                        }
                        catch {
                            return changed('context-account');
                        }
                    }
                }
                const buttonEnabled = button ? enabled(button) : false;
                const selected = selectInput(current);
                if (selected.terminal)
                    return changed(selected.reason ?? 'input-missing');
                let selectedValue: string | null = null;
                if (selected.input) {
                    const getter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.get;
                    if (!getter)
                        return changed('setter-unavailable');
                    selectedValue = getter.call(selected.input) as string;
                    if (selectedValue !== '' && (selectedValue.length > 512 || normalize(optionLabel) === '' || normalize(selectedValue) !== normalize(optionLabel)))
                        return changed('input-changed');
                }
                const unreadyReason: MarriottDestinationDiagnosticReason | null = !selected.input ? selected.reason ?? 'input-missing' : selectedValue === '' || !button ? 'input-missing' : !buttonEnabled ? 'input-disabled' : null;
                guard = pinReason();
                if (guard)
                    return changed(guard);
                // A late callback or synchronous inspection cannot spend an expired budget.
                // There is no await between these last checks and the sole native click.
                if (Date.now() >= readinessDeadline || Date.now() >= operationDeadline)
                    return unreadyReason ? changed(unreadyReason) : result('timeout');
                if (unreadyReason) {
                    await new Promise<void>(resolve => setTimeout(resolve, Math.min(250, readinessDeadline - Date.now())));
                    continue;
                }
                HTMLElement.prototype.click.call(button);
                // A click acknowledgement is independent of the following URL/document read.
                return result('submission-acknowledged');
            }
        }
        stage = 'input-readiness';
        let input: HTMLInputElement | undefined, openerClicked = false;
        const inputDeadline = Math.min(operationDeadline, Date.now() + 8000);
        while (!input) {
            guard = pinReason();
            if (guard)
                return changed(guard);
            const first = scan();
            if (first.refusal)
                return result(first.refusal);
            const selected = selectInput(first, openerClicked);
            if (selected.reason === 'input-ambiguous')
                return changed(selected.reason);
            input = selected.input;
            if (!input) {
                if (Date.now() >= inputDeadline) {
                    if (openerClicked)
                        stage = 'opener-click';
                    return changed(selected.reason!);
                }
                await new Promise<void>(resolve => setTimeout(resolve, Math.min(250, inputDeadline - Date.now())));
            }
        }
        stage = 'catalog-read';
        const initial = scan(), before = baseline(initial);
        inspect(initial, input, null, openerClicked);
        stage = 'fill';
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        if (!setter)
            return changed('setter-unavailable');
        stage = 'focus';
        HTMLElement.prototype.focus.call(input, { preventScroll: true });
        guard = pinReason();
        if (guard)
            return changed(guard);
        // A first focus remount permits one focus on its replacement before the only
        // setter. A second focus remount fails rather than chasing another input.
        const needsRefocus = !input.isConnected;
        if (needsRefocus)
            stage = 'pre-fill-reacquisition';
        while (true) {
            guard = pinReason();
            if (guard)
                return changed(guard);
            const current = scan();
            if (current.refusal)
                return result(current.refusal);
            const selected = selectInput(current, openerClicked);
            if (input.isConnected) {
                if (selected.input !== input)
                    return changed(selected.reason ?? 'input-changed');
                break;
            }
            if (selected.input) {
                input = selected.input;
                break;
            }
            if (selected.terminal || Date.now() >= inputDeadline)
                return changed(selected.reason!);
            await new Promise<void>(resolve => setTimeout(resolve, Math.min(250, inputDeadline - Date.now())));
        }
        if (needsRefocus) {
            stage = 'refocus';
            HTMLElement.prototype.focus.call(input, { preventScroll: true });
            guard = pinReason();
            if (guard)
                return changed(guard);
            if (!input.isConnected)
                return changed('input-detached');
            const current = scan();
            if (current.refusal)
                return result(current.refusal);
            const selected = selectInput(current, openerClicked);
            if (selected.input !== input)
                return changed(selected.reason ?? 'input-changed');
        }
        stage = 'fill';
        setter.call(input, searchText);
        stage = 'input-event';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        guard = pinReason();
        if (guard)
            return changed(guard);
        const deadline = Math.min(operationDeadline, Date.now() + 10000);
        stage = 'catalog-read';
        while (true) {
            stage = input.isConnected ? 'catalog-read' : 'input-reacquisition';
            guard = pinReason();
            if (guard)
                return changed(guard);
            const current = scan();
            if (current.refusal)
                return result(current.refusal);
            if (!input.isConnected) {
                const selected = selectInput(current, openerClicked);
                if (selected.input)
                    input = selected.input;
                else {
                    if (selected.terminal || Date.now() >= deadline)
                        return changed(selected.reason!);
                    await new Promise<void>(resolve => setTimeout(resolve, Math.min(250, deadline - Date.now())));
                    continue;
                }
            }
            stage = 'catalog-read';
            const exclusion = current.contextReason(input);
            if (exclusion)
                return changed(exclusion);
            if (!visible(input))
                return changed('input-hidden');
            if ((attr(input, 'type') ?? 'text').toLowerCase() !== 'text' || !destinationInputName(input, openerClicked))
                return changed('input-changed');
            const unavailable = unavailableInputReason(input);
            if (unavailable)
                return changed(unavailable);
            const evidence = inspect(current, input, before, openerClicked);
            if (mode === 'public-select') {
                if (evidence.catalogCount > 1) {
                    choices = [];
                    resolvedLabel = null;
                }
                else if (evidence.catalogCount === 1 && evidence.options.length)
                    choices = [...new Set(evidence.options.map(row => row.label))];
            }
            guard = pinReason();
            if (guard)
                return changed(guard);
            if (Date.now() >= deadline)
                return unverified(evidence.catalogCount > 1 ? 'ambiguous' : 'no-option');
            if (evidence.options.length) {
                // Freshly reacquire the declared catalog and option from this very document.
                const fresh = scan();
                if (fresh.refusal)
                    return result(fresh.refusal);
                const selectedInput = selectInput(fresh, openerClicked);
                if (selectedInput.input !== input)
                    return changed(selectedInput.reason ?? 'input-changed');
                const freshEvidence = inspect(fresh, input, before, openerClicked);
                const place = (value: string) => value.normalize('NFKC').replace(/(?:,|\s)\s*(?:United States|USA|US)\s*$/i, ', USA').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
                const options = freshEvidence.options.filter(row => place(row.label) === place(destination));
                if (mode === 'public-select') {
                    if (freshEvidence.catalogCount > 1) {
                        choices = [];
                        resolvedLabel = null;
                    }
                    else if (options.length)
                        choices = [...new Set(options.map(row => row.label))];
                    else if (freshEvidence.catalogCount === 1 && freshEvidence.options.length)
                        choices = [...new Set(freshEvidence.options.map(row => row.label))];
                }
                if (mode === 'public-select' && options.length > 1 && choices.length === 1) {
                    choices = [];
                    resolvedLabel = null;
                }
                if (mode === 'public-select' && options.length === 1) {
                    optionLabel = options[0]!.label;
                    resolvedLabel = optionLabel;
                }
                if (freshEvidence.catalogCount > 1 || options.length > 1)
                    return unverified('ambiguous');
                if (options.length === 0) {
                    if (Date.now() >= deadline)
                        return unverified('no-option');
                    await new Promise<void>(resolve => setTimeout(resolve, Math.min(250, deadline - Date.now())));
                    continue;
                }
                const option = fresh.ids.get(options[0]!.id)?.[0];
                if (!(option instanceof HTMLElement) || !enabled(option) || !visible(option) || !fresh.publicContext(option) || fresh.label(option, 160) !== optionLabel)
                    return unverified('option-unusable');
                let catalog: Element | null = option.parentElement, depth = 0;
                while (catalog && ++depth <= 8 && attr(catalog, 'role') !== 'listbox' && catalog.tagName !== 'DATALIST')
                    catalog = catalog.parentElement;
                if (!catalog || depth > 8 || !fresh.publicContainer(catalog))
                    return unverified('option-unusable');
                guard = pinReason();
                if (guard)
                    return changed(guard);
                if (Date.now() >= deadline)
                    return unverified('no-option');
                HTMLElement.prototype.click.call(option);
                const normalize = (value: string) => value.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
                const normalizedLabel = normalize(optionLabel), verificationDeadline = Math.min(operationDeadline, Date.now() + 2000);
                while (true) {
                    guard = pinReason();
                    if (guard)
                        return changed(guard);
                    const after = scan();
                    if (after.refusal)
                        return result(after.refusal);
                    const accepted = selectInput(after, openerClicked);
                    if (!accepted.input) {
                        if (accepted.terminal || Date.now() >= verificationDeadline)
                            return postClick('input-unavailable');
                        await new Promise<void>(resolve => setTimeout(resolve, Math.min(250, verificationDeadline - Date.now())));
                        continue;
                    }
                    // Read only the known public field filled by this operation. Its existing
                    // selection/context check permits a bounded safe mismatch value, never a
                    // preexisting field or an additional getter read.
                    const getter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.get;
                    if (!getter)
                        return changed('setter-unavailable');
                    const value = getter.call(accepted.input) as string;
                    const afterEvidence = inspect(after, accepted.input, null, openerClicked);
                    const dismissalRequired = normalize(searchText) === normalizedLabel;
                    if (dismissalRequired && (afterEvidence.catalogCount > 1 || afterEvidence.relationships.some(row => ['excluded', 'malformed', 'mismatched'].includes(row.status))))
                        return postClick('catalog-invalid');
                    // A detached old catalog is not dismissal if the current declared catalog
                    // was remounted and remains visible. Reacquire it through fresh relations.
                    const currentCatalogs = new Set<Element>();
                    for (const relation of afterEvidence.relationships.filter(row => row.status === 'resolved'))
                        for (const id of relation.ids) {
                            let target: Element | null = after.ids.get(id)?.[0] ?? null, depth = 0;
                            if (relation.attribute === 'aria-activedescendant')
                                while (target && ++depth <= 8 && attr(target, 'role') !== 'listbox')
                                    target = target.parentElement;
                            if (target && (attr(target, 'role') === 'listbox' || target.tagName === 'DATALIST'))
                                currentCatalogs.add(target);
                        }
                    const dismissed = [...currentCatalogs].every(currentCatalog => !visible(currentCatalog));
                    const valueMatches = value.length <= 512 && normalizedLabel !== '' && normalize(value) === normalizedLabel;
                    if (valueMatches && (!dismissalRequired || dismissed))
                        return result('selection-verified');
                    if (Date.now() >= verificationDeadline)
                        return valueMatches ? postClick('catalog-not-dismissed') : postClick('value-mismatch', safe(value, 160) && !accountContext.test(value) && !historyContext.test(value) ? value : null);
                    await new Promise<void>(resolve => setTimeout(resolve, Math.min(250, verificationDeadline - Date.now())));
                }
            }
            if (Date.now() >= deadline)
                return unverified(evidence.catalogCount > 1 ? 'ambiguous' : 'no-option');
            await new Promise<void>(resolve => setTimeout(resolve, Math.min(250, deadline - Date.now())));
        }
    }
    catch (error) {
        return changed(error instanceof DestinationFailure ? error.reason : 'unexpected-exception');
    }
}
