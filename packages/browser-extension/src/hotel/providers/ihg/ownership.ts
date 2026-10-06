import { validProof, type AccountProof } from '../../../account-protocol.js';
import { exactKeys } from '../../../protocol.js';
import { type HotelAccountRequest } from '../../protocol.js';
import { type HotelBrowserApi, type HotelTab } from '../../runtime.js';
import { type IhgOwnershipClass } from './protocol.js';
export const ihgHumanOwnershipKey = 'hotelIhgHumanOwnershipV1';
export const ihgOwnershipSessionKey = 'hotelIhgOwnershipSessionV1';
export interface IhgHumanOwnership {
    version: 1 | 2;
    kind?: 'session-anchor';
    source: 'ihg';
    profile: string;
    expected: AccountProof | null;
    generation: string;
    nonce: string;
    root: number;
    documentId: string;
    owned: number[];
    overflow: boolean;
}
// Stale-generation branches carry their own finite stage so a receipt can
// distinguish a surviving anchor from a probe failure or a storage race.
export type IhgOwnershipStage = 'ihg-owned-tab-unavailable' | 'ihg-ownership-storage-failed' | 'ihg-ownership-context-mismatch' | 'ihg-anchor-stale-live' | 'ihg-handoff-stale-live' | 'ihg-ownership-stale-probe-error' | 'ihg-ownership-stale-changed' | 'ihg-ownership-generation-invalid' | 'ihg-anchor-overflow-stale';
export class IhgOwnershipError extends Error {
    constructor(readonly stage: IhgOwnershipStage) { super(stage); }
}
// A valid v2 session anchor from an older ownership generation whose recorded
// tabs may still exist. Opted-in credential-free checks prove the account in a
// fresh tab without adopting, closing or rewriting it. The snapshot is the exact
// stored record and generation, revalidated before any proof is returned.
export interface IhgStaleAnchor {
    stale: 'session-anchor';
    profile: string;
    record: string;
    generation: string | undefined;
}
const hex = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const id = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) > 0 && Number(v) <= 2147483647;
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(run: () => Promise<T>): Promise<T> { const task = queue.then(run); queue = task.catch(() => { }); return task; }
function storage(api: HotelBrowserApi) {
    if (!api.storage?.local || !api.storage.session)
        throw new IhgOwnershipError('ihg-ownership-storage-failed');
    return api.storage;
}
function valid(value: unknown): value is IhgHumanOwnership {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return false;
    const v = value as unknown as IhgHumanOwnership;
    if (v.version === 1 && !exactKeys(value, ['version', 'source', 'profile', 'expected', 'generation', 'nonce', 'root', 'documentId', 'owned', 'overflow']))
        return false;
    if (v.version === 2 && (!exactKeys(value, ['version', 'kind', 'source', 'profile', 'expected', 'generation', 'nonce', 'root', 'documentId', 'owned', 'overflow']) || v.kind !== 'session-anchor'))
        return false;
    return (v.version === 1 || v.version === 2) && v.source === 'ihg' && typeof v.profile === 'string' && /^[a-z0-9_-]{1,32}$/.test(v.profile) && (v.expected === null || validProof(v.expected)) && hex(v.generation) && hex(v.nonce) && id(v.root) && typeof v.documentId === 'string' && v.documentId.length > 0 && v.documentId.length <= 256 && typeof v.overflow === 'boolean' && Array.isArray(v.owned) && v.owned.length > 0 && v.owned.length <= 64 && v.owned.every(id) && new Set(v.owned).size === v.owned.length && v.owned.includes(v.root);
}
async function records(api: HotelBrowserApi): Promise<Record<string, IhgHumanOwnership>> {
    const value = (await storage(api).local.get(ihgHumanOwnershipKey))[ihgHumanOwnershipKey];
    if (value === undefined)
        return Object.create(null) as Record<string, IhgHumanOwnership>;
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 32 || Object.entries(value).some(([profile, record]) => !valid(record) || record.profile !== profile))
        throw new IhgOwnershipError('ihg-owned-tab-unavailable');
    return Object.assign(Object.create(null), value) as Record<string, IhgHumanOwnership>;
}
async function generation(api: HotelBrowserApi, create = false): Promise<string | undefined> {
    const area = storage(api).session, value = (await area.get(ihgOwnershipSessionKey))[ihgOwnershipSessionKey];
    if (value !== undefined) {
        if (!hex(value))
            throw new IhgOwnershipError('ihg-ownership-generation-invalid');
        return value;
    }
    if (!create)
        return;
    const next = [...crypto.getRandomValues(new Uint8Array(32))].map(n => n.toString(16).padStart(2, '0')).join('');
    await area.set({ [ihgOwnershipSessionKey]: next });
    if ((await area.get(ihgOwnershipSessionKey))[ihgOwnershipSessionKey] !== next)
        throw new IhgOwnershipError('ihg-ownership-storage-failed');
    return next;
}
const matches = (record: IhgHumanOwnership, request: HotelAccountRequest) => record.source === request.source && record.profile === request.profile && (request.action === 'attach' ? record.expected === null : record.expected?.salt === request.expected.salt && record.expected.identityDigest === request.expected.identityDigest);
export function findIhgHumanOwnership(api: HotelBrowserApi, request: HotelAccountRequest, options: {
    staleAnchor?: 'ephemeral';
} = {}): Promise<IhgHumanOwnership | IhgStaleAnchor | null> {
    return serial(async () => {
        let record = (await records(api))[request.profile];
        if (!record)
            return null;
        if (!matches(record, request))
            throw new IhgOwnershipError('ihg-ownership-context-mismatch');
        const currentGeneration = await generation(api);
        if (record.overflow) {
            // An acknowledged tab removal can lag behind tabs.get and older workers
            // persisted that race as overflow. Same-session tab IDs are not reused, so
            // reconcile only the exact recorded descendants and preserve the anchor.
            if (record.version !== 2 || record.kind !== 'session-anchor')
                throw new IhgOwnershipError('ihg-owned-tab-unavailable');
            if (record.generation !== currentGeneration)
                throw new IhgOwnershipError('ihg-anchor-overflow-stale');
            try {
                await api.tabs.get(record.root);
            }
            catch {
                throw new IhgOwnershipError('ihg-owned-tab-unavailable');
            }
            for (const tabId of record.owned)
                if (tabId !== record.root && !await closeAnchorDescendant(api, tabId))
                    throw new IhgOwnershipError('ihg-owned-tab-unavailable');
            const all = await records(api), latest = all[request.profile];
            if (!latest || latest.nonce !== record.nonce || latest.generation !== record.generation || !latest.overflow || !matches(latest, request))
                throw new IhgOwnershipError('ihg-owned-tab-unavailable');
            record = { ...latest, owned: [latest.root], overflow: false };
            if (!valid(record))
                throw new IhgOwnershipError('ihg-owned-tab-unavailable');
            all[request.profile] = record;
            await storage(api).local.set({ [ihgHumanOwnershipKey]: all });
        }
        if (record.generation === currentGeneration)
            return record;
        // A browser/extension session change invalidates the old ownership generation,
        // but Chrome can leave the durable record behind after every owned tab is gone.
        // Query only the recorded IDs, for existence only. Exact no-such-tab errors
        // prove absence; an ambiguous API failure keeps the record and fails closed.
        // A live ID fails closed too, except for an opted-in credential-free check of
        // a v2 session anchor, which leaves the record untouched (see IhgStaleAnchor).
        // After a browser restart a live ID may be an unrelated user tab, so it is
        // never adopted, closed, navigated or read.
        const anchor = record.version === 2 && record.kind === 'session-anchor', ephemeral = anchor && options.staleAnchor === 'ephemeral' && request.action === 'check';
        let live = false;
        for (const tabId of record.owned) {
            let present: boolean;
            try {
                await api.tabs.get(tabId);
                present = true;
            }
            catch (error) {
                if (!noTab(error, tabId))
                    throw new IhgOwnershipError('ihg-ownership-stale-probe-error');
                present = false;
            }
            if (present) {
                if (!ephemeral)
                    throw new IhgOwnershipError(anchor ? 'ihg-anchor-stale-live' : 'ihg-handoff-stale-live');
                live = true;
            }
        }
        // Re-read both stores after the tab probes. The record must be exactly the one
        // whose IDs were probed (every field, not only its identity and owned set), so
        // a concurrent change can be neither erased by cleanup nor snapshotted as stale.
        const all = await records(api), latest = all[request.profile], afterGeneration = await generation(api), probed = JSON.stringify(record);
        if (!latest || JSON.stringify(latest) !== probed || afterGeneration !== currentGeneration)
            throw new IhgOwnershipError('ihg-ownership-stale-changed');
        if (live)
            return { stale: 'session-anchor', profile: request.profile, record: probed, generation: afterGeneration };
        delete all[request.profile];
        await storage(api).local.set({ [ihgHumanOwnershipKey]: all });
        return null;
    });
}
export const isIhgStaleAnchor = (value: IhgHumanOwnership | IhgStaleAnchor | null): value is IhgStaleAnchor => value !== null && 'stale' in value;
// Read-only: true only if the stored record and ownership generation are
// exactly the snapshot taken when the stale anchor was observed.
export function ihgStaleAnchorUnchanged(api: HotelBrowserApi, snapshot: IhgStaleAnchor): Promise<boolean> {
    return serial(async () => {
        const latest = (await records(api))[snapshot.profile];
        return latest !== undefined && JSON.stringify(latest) === snapshot.record && await generation(api) === snapshot.generation;
    });
}
export function saveIhgHumanOwnership(api: HotelBrowserApi, request: HotelAccountRequest, root: number, documentId: string, owned: number[]): Promise<IhgHumanOwnership> {
    return serial(async () => {
        const all = await records(api), prior = all[request.profile];
        if (prior && !matches(prior, request))
            throw new IhgOwnershipError('ihg-ownership-context-mismatch');
        const current = await generation(api, !prior);
        if (!current || prior && prior.generation !== current)
            throw new IhgOwnershipError('ihg-owned-tab-unavailable');
        const record: IhgHumanOwnership = prior ?? { version: 1, source: 'ihg', profile: request.profile, expected: request.action === 'attach' ? null : { ...request.expected }, generation: current, nonce: [...crypto.getRandomValues(new Uint8Array(32))].map(n => n.toString(16).padStart(2, '0')).join(''), root, documentId, owned: [], overflow: false };
        if (record.root !== root || record.overflow)
            throw new IhgOwnershipError('ihg-owned-tab-unavailable');
        record.owned = [...new Set([...record.owned, ...owned])];
        record.documentId = documentId;
        if (!valid(record))
            throw new IhgOwnershipError('ihg-owned-tab-unavailable');
        all[request.profile] = record;
        await storage(api).local.set({ [ihgHumanOwnershipKey]: all });
        return record;
    });
}
export function saveIhgSessionAnchor(api: HotelBrowserApi, scope: {
    source: 'ihg';
    profile: string;
    expected: AccountProof;
}, root: number, documentId: string, owned: number[]): Promise<IhgHumanOwnership> {
    return serial(async () => {
        const all = await records(api), prior = all[scope.profile];
        if (prior && (prior.root !== root || prior.overflow || prior.source !== scope.source || prior.profile !== scope.profile || prior.expected !== null && (prior.expected.salt !== scope.expected.salt || prior.expected.identityDigest !== scope.expected.identityDigest)))
            throw new IhgOwnershipError(prior.root !== root || prior.overflow ? 'ihg-owned-tab-unavailable' : 'ihg-ownership-context-mismatch');
        const current = await generation(api, !prior);
        if (!current || prior && prior.generation !== current)
            throw new IhgOwnershipError('ihg-owned-tab-unavailable');
        const record: IhgHumanOwnership = { version: 2, kind: 'session-anchor', source: 'ihg', profile: scope.profile, expected: { ...scope.expected }, generation: current, nonce: prior?.nonce ?? [...crypto.getRandomValues(new Uint8Array(32))].map(n => n.toString(16).padStart(2, '0')).join(''), root, documentId, owned: [...new Set([...(prior?.owned ?? []), ...owned, root])], overflow: prior?.overflow ?? false };
        if (!valid(record))
            throw new IhgOwnershipError('ihg-owned-tab-unavailable');
        all[scope.profile] = record;
        await storage(api).local.set({ [ihgHumanOwnershipKey]: all });
        return record;
    });
}
export function pruneIhgSessionAnchor(api: HotelBrowserApi, record: IhgHumanOwnership, documentId: string): Promise<IhgHumanOwnership> {
    return serial(async () => {
        const all = await records(api), current = all[record.profile];
        if (!current || current.version !== 2 || current.kind !== 'session-anchor' || current.nonce !== record.nonce || current.generation !== await generation(api) || current.root !== record.root || current.expected === null || current.overflow)
            throw new IhgOwnershipError('ihg-owned-tab-unavailable');
        const next: IhgHumanOwnership = { ...current, documentId, owned: [current.root], overflow: false };
        if (!valid(next))
            throw new IhgOwnershipError('ihg-owned-tab-unavailable');
        all[record.profile] = next;
        await storage(api).local.set({ [ihgHumanOwnershipKey]: all });
        return next;
    });
}
export function currentIhgHumanOwnership(api: HotelBrowserApi, record: IhgHumanOwnership): Promise<IhgHumanOwnership> {
    return serial(async () => {
        const current = (await records(api))[record.profile];
        if (!current || current.nonce !== record.nonce || current.generation !== await generation(api) || current.overflow)
            throw new IhgOwnershipError('ihg-owned-tab-unavailable');
        return current;
    });
}
export function includeIhgOwnedTab(api: HotelBrowserApi, record: IhgHumanOwnership, tabId: number): Promise<void> {
    return serial(async () => {
        const all = await records(api), current = all[record.profile];
        if (!current || current.nonce !== record.nonce || current.generation !== await generation(api) || !id(tabId))
            throw new IhgOwnershipError('ihg-owned-tab-unavailable');
        if (!current.owned.includes(tabId)) {
            if (current.owned.length >= 64)
                current.overflow = true;
            else
                current.owned.push(tabId);
            await storage(api).local.set({ [ihgHumanOwnershipKey]: all });
        }
        if (current.overflow)
            throw new IhgOwnershipError('ihg-owned-tab-unavailable');
    });
}
export function clearIhgHumanOwnership(api: HotelBrowserApi, record: IhgHumanOwnership): Promise<void> {
    return serial(async () => {
        const all = await records(api), current = all[record.profile];
        if (!current || current.nonce !== record.nonce || current.generation !== await generation(api) || current.overflow || current.owned.length !== record.owned.length || current.owned.some(id => !record.owned.includes(id)))
            throw new IhgOwnershipError('ihg-owned-tab-unavailable');
        delete all[record.profile];
        await storage(api).local.set({ [ihgHumanOwnershipKey]: all });
    });
}
const noTab = (error: unknown, tabId: number) => error instanceof Error && error.message === `No tab with id: ${tabId}.`;
const wait = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));
async function closeAnchorDescendant(api: HotelBrowserApi, tabId: number): Promise<boolean> {
    const deadline = Date.now() + 1000;
    while (true) {
        try {
            await api.tabs.remove(tabId);
        }
        catch (error) {
            if (noTab(error, tabId))
                return true;
            return false;
        }
        try {
            await api.tabs.get(tabId);
        }
        catch (error) {
            return noTab(error, tabId);
        }
        if (Date.now() >= deadline)
            return false;
        await wait(200);
    }
}
// Register at worker top level. Human descendants are recorded for handoff;
// exact anchor descendants are closed so idle provider popups cannot accumulate.
// No provider document is read. Same-session IDs are never reused.
export function trackIhgHumanTabCreated(api: HotelBrowserApi, tab: HotelTab): Promise<void> {
    if (!id(tab.id) || !id(tab.openerTabId))
        return Promise.resolve();
    return serial(async () => {
        const current = await generation(api);
        if (!current)
            return;
        const all = await records(api);
        let changed = false;
        for (const record of Object.values(all))
            if (record.generation === current && record.owned.includes(tab.openerTabId!) && !record.owned.includes(tab.id!)) {
                if (record.version === 2 && record.kind === 'session-anchor') {
                    // A durable anchor may outlive any command. Close only its exact opener
                    // descendants so an idle provider popup cannot accumulate unnoticed.
                    // Chrome may acknowledge tabs.remove before tabs.get observes absence, so
                    // retry within a bounded window before poisoning the durable record.
                    if (!await closeAnchorDescendant(api, tab.id!)) {
                        if (record.owned.length < 64)
                            record.owned.push(tab.id!);
                        record.overflow = true;
                        changed = true;
                    }
                    continue;
                }
                if (record.owned.length >= 64)
                    record.overflow = true;
                else
                    record.owned.push(tab.id!);
                changed = true;
            }
        if (changed)
            await storage(api).local.set({ [ihgHumanOwnershipKey]: all });
    });
}
// Read-only classification of the ownership record as recovery (no stale-anchor
// opt-in) would see it. It only reads local/session storage and probes recorded
// IDs with tabs.get for existence: no storage write, no tab create, close,
// update or navigation, and no ownership retention. Only the exact "no such tab"
// error counts as absent; any other lookup failure is `probe-error`. Both stores
// are re-read after the probes; any change is `changed-during-read`.
export function inspectIhgOwnership(api: HotelBrowserApi, request: {
    source: 'ihg';
    profile: string;
    expected: AccountProof;
}): Promise<IhgOwnershipClass> {
    return serial(async () => {
        if (!api.storage?.local || !api.storage.session)
            return 'storage-unavailable';
        const local = api.storage.local, session = api.storage.session;
        const snapshot = async () => JSON.stringify([(await local.get(ihgHumanOwnershipKey))[ihgHumanOwnershipKey] ?? null, (await session.get(ihgOwnershipSessionKey))[ihgOwnershipSessionKey] ?? null]);
        const before = await snapshot();
        const settled = async (value: IhgOwnershipClass): Promise<IhgOwnershipClass> => await snapshot() === before ? value : 'changed-during-read';
        let all: Record<string, IhgHumanOwnership>;
        try {
            all = await records(api);
        }
        catch {
            return settled('record-invalid');
        }
        const record = all[request.profile];
        if (!record)
            return settled('none');
        if (record.source !== request.source || record.profile !== request.profile || record.expected === null || record.expected.salt !== request.expected.salt || record.expected.identityDigest !== request.expected.identityDigest)
            return settled('context-mismatch');
        let current: string | undefined;
        try {
            current = await generation(api);
        }
        catch {
            return settled('generation-invalid');
        }
        const anchor = record.version === 2 && record.kind === 'session-anchor', fresh = record.generation === current;
        if (record.overflow)
            return settled(fresh ? 'overflow-current' : 'overflow-stale');
        const exists = async (tabId: number): Promise<boolean | 'error'> => {
            try {
                await api.tabs.get(tabId);
                return true;
            }
            catch (error) {
                return noTab(error, tabId) ? false : 'error';
            }
        };
        if (fresh) {
            if (!anchor)
                return settled('current-v1');
            const root = await exists(record.root);
            return settled(root === 'error' ? 'probe-error' : root ? 'current-v2-root-live' : 'current-v2-root-absent');
        }
        let live = false;
        for (const tabId of record.owned) {
            const present = await exists(tabId);
            if (present === 'error')
                return settled('probe-error');
            if (present)
                live = true;
        }
        return settled(anchor ? (live ? 'stale-v2-live' : 'stale-v2-absent') : (live ? 'stale-v1-live' : 'stale-v1-absent'));
    });
}
