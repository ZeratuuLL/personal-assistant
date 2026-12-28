import {PrimitiveError, type PrimitiveGrant} from '../../../browser-extension/src/primitives/client.js';
import type {Action, CommandParams, CommandResults} from '../../../browser-extension/src/primitives/wire.js';
import {hotelTrace} from './trace.js';

/** The attribute local code sets on `<html>` to name a tab to the password extension, which fills no other. */
export const passwordTabMark = 'data-pa-tab';
const marksTab = (action: Action): boolean => action.kind === 'attribute' && action.name.toLowerCase() === passwordTabMark;

/** A hidden operation's grant: while `reading`, every tab is created emulated and none is shown. A tab
 * created so never takes `passwordTabMark`, also after the read or once its debugger detached: the password
 * extension cannot tell it from an ordinary tab in every case. Its close
 * reports what the extension saw of those tabs beside the number of creates that returned one. */
export function hiddenGrant(grant: PrimitiveGrant, source: string, reading: () => boolean): PrimitiveGrant {
    let requested = 0;
    // Handles, kept until the grant closes: a tab Chrome replaced keeps its own.
    const tabs = new Set<string>(), documents = new Set<string>();
    const refuseMark = (document: string, actions: Action[]) => {
        if (documents.has(document) && actions.some(marksTab)) throw new PrimitiveError('unauthorized-action', 'none');
    };
    return {
        id: grant.id, deadline: grant.deadline, epoch: grant.epoch,
        async call(command, params, options) {
            if (command === 'dom.act') { const p = params as CommandParams['dom.act']; refuseMark(p.document, [p.action]); }
            if (command === 'dom.batch') { const p = params as CommandParams['dom.batch']; refuseMark(p.document, p.steps.flatMap(step => step.op === 'act' ? [step.action] : [])); }
            if (command === 'document.bind') {
                const bound = await grant.call(command, params, options);
                if (tabs.has((params as CommandParams['document.bind']).tab)) documents.add((bound as CommandResults['document.bind']).document);
                return bound;
            }
            if (!reading()) return grant.call(command, params, options);
            if (command === 'tab.present') throw new PrimitiveError('unauthorized-action', 'none');
            if (command !== 'tab.create') return grant.call(command, params, options);
            const created = await grant.call(command, {...params, focus: 'emulated'}, options);
            requested++;
            tabs.add((created as CommandResults['tab.create']).tab);
            return created;
        },
        onEvent: listener => grant.onEvent(listener),
        async close() {
            const closed = await grant.close(), {cleanup, hidden} = closed;
            hotelTrace({source, stage: 'cleanup', step: 'hidden-tabs', phase: 'point', counts: {requested, 'cleanup-confirmed': Number(cleanup === 'confirmed'), ...hidden ? {created: hidden.created, removed: hidden.removed, front: hidden.front, presented: hidden.presented,
                detached: hidden.detached, replaced: hidden.replaced, 'child-front': hidden.childFront, complete: Number(hidden.complete)} : {}}});
            return closed;
        },
    };
}
