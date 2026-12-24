/** The production `primitive` method service (transport/primitive.ts): each accepted lane gets
 * G0's own executor, bounded by the connector's reply frame. Provider-neutral: the executor holds
 * no hotel knowledge, and this module only adapts Chrome, the durable action suppression and the
 * frame bound to it. */
import type {ChromeApi} from '../../../chrome/api.js';
import {tabScopes} from '../../../chrome/tab-scope.js';
import {createPrimitiveExecutor, type ExecutorOptions, type PrimitiveChrome, type PrimitiveExecutor} from '../../../primitives/executor.js';
import type {SuppressionStore} from '../../../primitives/credential.js';
import {primitiveLimits} from '../../../primitives/wire.js';
import type {PrimitiveService} from '../transport/primitive.js';
import {PrimitiveLeases} from '../../primitive-leases.js';

/** The connector's reply bound for a primitive reply frame: the 4 MiB frame less its envelope. */
export const connectorPrimitiveReplyBytes = primitiveLimits.connectorReplyBytes - primitiveLimits.envelopeBytes;
export const primitiveSuppressionKey = 'hotelsPrimitiveSuppressionV1';
const suppressionEntries = 512;

/** Lane-and-action keys of credential submissions, kept across worker restarts so a replayed
 * action is refused; the oldest are dropped past a fixed count. */
export function storageSuppression(storage: ChromeApi['storage']['local'], key = primitiveSuppressionKey): SuppressionStore {
    const read = async (): Promise<string[]> => { const value = (await storage.get(key))[key]; return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []; };
    let writes: Promise<unknown> = Promise.resolve();
    return {
        has: async entry => (await read()).includes(entry),
        add: entry => { const next = writes.then(async () => { const all = (await read()).filter(v => v !== entry); all.push(entry); await storage.set({[key]: all.slice(-suppressionEntries)}); }); writes = next.catch(() => {}); return next; },
    };
}
export function hostPermissionsOf(runtime: Pick<ChromeApi['runtime'], 'getManifest'>): string[] {
    const permissions: unknown = runtime.getManifest().host_permissions;
    return Array.isArray(permissions) ? permissions.filter((p): p is string => typeof p === 'string') : [];
}
/** `chrome.tabs.onReplaced` (the shared hub event): the executor and the lease store follow a
 * prerendered replacement of an owned or retained tab. */
export function primitiveService(chrome: ChromeApi, hostPermissions: readonly string[], pages?: ExecutorOptions['pages']): Required<PrimitiveService> {
    const suppression = storageSuppression(chrome.storage.local);
    const tabs = chrome.tabs as unknown as PrimitiveChrome['tabs'];
    const leases = new PrimitiveLeases(chrome.storage.session, tabs);
    // Which lane holds each open grant, so a prepared fill reaches exactly that lane's executor.
    const grants = new Map<string, {source: string; executor: PrimitiveExecutor}>();
    return {
        hostPermissions,
        open({policy, session, emit}) {
            const executor = createPrimitiveExecutor({chrome: {...chrome, tabs} as unknown as PrimitiveChrome, policy, session, suppression, leases, maxReplyBytes: connectorPrimitiveReplyBytes, ...pages ? {pages} : {},
                emit: frame => { emit(frame); return true; }, openTab: tabScopes(chrome).placement(session.lane, placed => emit({type: 'admission', event: {type: 'placement', ...placed, at: Date.now()}}))});
            return {
                handle: async frame => {
                    const reply = await executor.execute(frame);
                    if (reply.ok && reply.command === 'grant.open') grants.set((reply.result as {grant: string}).grant, {source: policy.source, executor});
                    if (reply.command === 'grant.close' && frame.grant) grants.delete(frame.grant);
                    return reply;
                },
                dispose: () => { for (const [id, entry] of grants) if (entry.executor === executor) grants.delete(id); void executor.dispose().catch(() => undefined); },
            };
        },
        fill: source => async request => {
            const entry = grants.get(request.grant);
            if (!entry || entry.source !== source) { request.secret.password = ''; return {filled: false, submitted: 'not-dispatched', stage: 'refused'}; }
            return entry.executor.fillPrepared(request);
        },
    };
}
