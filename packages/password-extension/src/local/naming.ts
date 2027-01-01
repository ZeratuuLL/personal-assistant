/** Names one step's elements to the password extension and checks that it found the same ones.
 *
 * The two extensions share no handles, so the page itself carries the names (`marks` in
 * `protocol.ts`). The order is the point: whatever the browser extension must still read or change
 * comes first, and the private mark, after which it withholds the inputs, comes last. */
import type {CommandParams} from '../../../browser-extension/src/primitives/wire.js';
import {marks, prepared, type Exchange, type Fields, type PrepareRefusal} from '../protocol.js';
import {randomHex} from '../sealed.js';
import {NoAnswer, Refused} from './client.js';
import type {PreparedStep, SignInStep, StepRefusal, Unavailable} from './types.js';

export type Ask = (request: Exchange['prepare']['request']) => Promise<unknown>;
class Stop extends Error { constructor(readonly refused: StepRefusal['refused']) { super(refused); } }
/** The page is no longer the one the handles came from. A field that was marked a moment ago and is
 * not found belongs here too. */
const changed = new Set<StepRefusal['refused']>(['stale-handle', 'tab-gone', 'document-changed', 'field-not-found', 'not-confirmed']);
const prepareRefusals = ['tab-not-found', 'hidden-tab', 'field-not-found', 'wrong-field-type', 'not-post', 'document-changed'] as const satisfies PrepareRefusal[];
/** What the browser extension says about the page or the element; any other failure is the grant's. */
const pageCodes: Record<string, StepRefusal['refused']> = {'stale-handle': 'stale-handle', 'document-changed': 'document-changed', 'tab-gone': 'tab-gone', 'unauthorized-action': 'refused', 'unauthorized-origin': 'refused'};
const roles = ['username', 'password', 'submit'] as const;

export async function prepareStep(step: SignInStep, ask: Ask): Promise<PreparedStep | StepRefusal | Unavailable> {
    const {grant, document, targets, mode, submit, world} = step;
    const read = async (query: Omit<CommandParams['dom.read'], 'document'>) => (await grant.call('dom.read', {document, ...query})).rows;
    const mark = (node: string, name: string, value: string) => grant.call('dom.act', {document, node, action: {kind: 'attribute', name, value}});
    const only = async (query: Omit<CommandParams['dom.read'], 'document' | 'fields'>) => { const [row, more] = await read({...query, fields: ['node']}); if (!row?.node || more) throw new Stop('field-not-found'); return row.node; };
    const named = roles.flatMap(role => targets[role] === undefined ? [] : [{role, node: targets[role]}]);

    await step.post?.();
    try {
        const fields: Fields = {}, parents = new Map<string, string>();
        for (const {role, node} of named) {
            // A withheld input takes no attribute, so its parent is marked and the field is counted there.
            // Withheld are password inputs, and after the first step every input of the document.
            const [self] = await read({root: node, path: [{closest: '*'}], fields: ['tag']});
            if (!self?.redacted) {
                const own = randomHex(16);
                await mark(node, marks.field, own);
                fields[role] = `[${marks.field}="${own}"]`;
                continue;
            }
            const parent = await only({root: node, path: ['parent']});
            if (!parents.has(parent)) { parents.set(parent, randomHex(16)); await mark(parent, marks.field, parents.get(parent)!); }
            const place = (await read({root: parent, path: [{css: ':scope > *'}], fields: ['node']})).findIndex(row => row.node === node);
            if (place < 0) throw new Stop('stale-handle');
            fields[role] = `[${marks.field}="${parents.get(parent)!}"] > :nth-child(${place + 1})`;
        }
        // New for each step. The old one is not taken off when a step ends: the page may be on its way
        // to the next one then, and an action cut short by that would leave the grant uncertain.
        const html = await only({path: [{css: 'html'}]}), tab = randomHex(16);
        try { await mark(html, marks.tab, tab); }
        // The hidden read's own grant refuses this mark (`hotel-harness/src/connector/hidden-grant.ts`).
        catch (error) { throw codeOf(error) === 'unauthorized-action' ? new Stop('hidden-tab') : error; }
        await mark(html, marks.private, '');

        const answer = await ask({mark: tab, fields, mode, submit, world});
        if (!prepared(answer) || Object.keys(answer.confirm).length !== named.length) throw new Stop('invalid-answer');
        for (const {role, node} of named) {
            const [self] = await read({root: node, path: [{closest: '*'}], fields: ['attributes'], attributes: [marks.confirm]});
            const value = self?.attributes?.[0]?.value;
            if (value == null || value !== answer.confirm[role]) throw new Stop('not-confirmed');
        }
        const {session, document: theirs, targets: handle, facts, factsDigest, submitMethod} = answer;
        return {document, facts, submitMethod, entry: {grant: session, document: theirs, prepared: {document: theirs, targets: handle, facts, factsDigest}}};
    } catch (error) {
        if (error instanceof NoAnswer) return {unavailable: error.reason};
        const refused = error instanceof Stop ? error.refused : error instanceof Refused ? prepareRefusals.find(code => code === error.code) ?? 'refused' : pageCodes[codeOf(error) ?? ''];
        if (!refused) throw error;
        return {refused, changed: changed.has(refused)};
    }
}
const codeOf = (error: unknown): string | undefined => { const code = (error as {code?: unknown} | null)?.code; return typeof code === 'string' ? code : undefined; };
