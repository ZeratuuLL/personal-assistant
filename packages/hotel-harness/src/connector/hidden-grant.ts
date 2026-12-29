import {PrimitiveError, type PrimitiveGrant} from '../../../browser-extension/src/primitives/client.js';
import {hotelTrace} from './trace.js';

/** A hidden operation's grant: while `reading`, every tab is created emulated and none is shown. Its close
 * reports what the extension saw of those tabs beside the number of creates that returned one. */
export function hiddenGrant(grant: PrimitiveGrant, source: string, reading: () => boolean): PrimitiveGrant {
    let requested = 0;
    return {
        id: grant.id, deadline: grant.deadline, epoch: grant.epoch,
        async call(command, params, options) {
            if (!reading()) return grant.call(command, params, options);
            if (command === 'tab.present') throw new PrimitiveError('unauthorized-action', 'none');
            if (command !== 'tab.create') return grant.call(command, params, options);
            const created = await grant.call(command, {...params, focus: 'emulated'}, options);
            requested++;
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
