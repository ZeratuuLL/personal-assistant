/** Hidden reads, and the shadow that checks them against the visible ones.
 *
 * A hidden operation (`LocalHotelOperation.hidden`) reads in tabs the person never sees; its account
 * checks and sign-in keep ordinary ones. A shadow is a whole process started with
 * `--installation test --shadow <proof file>`: every source is hidden for the whole operation, a sign-in
 * or verification page ends it, and it writes what happened to its tabs as JSON lines:
 * `grant-open {grant}`, `grant-close {grant, cleanup, requested, hidden}` and `stopped {at}`. */
import fs from 'node:fs';
import path from 'node:path';
import {PrimitiveError, type PrimitiveGrant} from '../../browser-extension/src/primitives/client.js';
import type {InstallationInstance} from '../../browser-extension/src/installation-instance.mjs';
import {hideEveryTab} from '../../domain_api/tab-placement.js';
import {hotelTrace} from './connector/trace.js';
import {HotelError} from './errors.js';

let proofFile: string | undefined;
export const isShadow = (): boolean => proofFile !== undefined;
const prove = (line: Record<string, unknown>): void => { if (proofFile !== undefined) fs.appendFileSync(proofFile, JSON.stringify(line) + '\n', {mode: 0o600}); };

/** The command's arguments without `--shadow <proof file>`, which starts the shadow. It and the test
 * installation are only ever given together. */
export function shadowArguments({args, instance}: {args: string[]; instance: InstallationInstance}): string[] {
    const at = args.indexOf('--shadow'), file = args[at + 1];
    if ((at >= 0) !== (instance.id === 'test')) throw new HotelError('INVALID_INPUT');
    if (at < 0) return args;
    if (!file || !path.isAbsolute(file)) throw new HotelError('INVALID_INPUT');
    proofFile = file;
    hideEveryTab();
    return [...args.slice(0, at), ...args.slice(at + 2)];
}

/** What a shadow's run ends with. `signIn`: an ordinary run would now sign in or read again signed out.
 * A shadow does neither. */
export function shadowStop(error: unknown, signIn: boolean): unknown {
    if (signIn || error instanceof HotelError && ['SIGNED_OUT', 'VERIFICATION_REQUIRED'].includes(error.code)) prove({event: 'stopped', at: 'sign-in-or-verification'});
    return signIn ? new HotelError('SIGNED_OUT') : error;
}

/** A hidden operation's grant: while `reading`, every tab is created emulated and none is shown. Its close
 * reports what the extension saw of those tabs beside the number of creates that returned one. */
export function hiddenGrant(grant: PrimitiveGrant, source: string, reading: () => boolean): PrimitiveGrant {
    let requested = 0;
    prove({event: 'grant-open', grant: grant.id});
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
            prove({event: 'grant-close', grant: grant.id, cleanup, requested, hidden});
            hotelTrace({source, stage: 'cleanup', step: 'hidden-tabs', phase: 'point', counts: {requested, 'cleanup-confirmed': Number(cleanup === 'confirmed'), ...hidden ? {created: hidden.created, removed: hidden.removed, front: hidden.front, presented: hidden.presented,
                detached: hidden.detached, replaced: hidden.replaced, 'child-front': hidden.childFront, complete: Number(hidden.complete)} : {}}});
            return closed;
        },
    };
}
