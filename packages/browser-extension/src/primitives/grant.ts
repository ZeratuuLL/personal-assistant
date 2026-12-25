/** The browser-primitives authorization model (g0-contract.md section 3): what a grant binds,
 * and the pure checks the executor makes before every command and again before every effect.
 * Provider-neutral: origins come from the lane's accepted policy only. */
import {commandActs, commandClass, type CommandClass, type CommandFrame, type FieldEvent, type PrimitiveErrorCode, type FormMethod} from './wire.js';
import type {ObserveRule, RequestRule, VerifiedPolicy} from './policy.js';
import type {AuthenticatedSession} from './handshake.js';

/** `presented`: `tab.present` handed this tab to the user during the grant. */
export interface OwnedTab {handle: string; chromeId: number; windowId?: number; ownWindow: boolean; state: 'open' | 'closed' | 'uncertain'; presented?: true}
export interface BoundDocument {handle: string; tab: OwnedTab; chromeDocument: string; origin: string}
/** `sink`: the stored response of one `request.send`, readable for later chunks. */
export interface OwnedObserver {handle: string; document: BoundDocument; export: 'body' | 'status' | 'sealed'; rule: ObserveRule | RequestRule; sink?: true}
export interface PreparedTargets {handle: string; document: BoundDocument; targets: {username?: string; password?: string; submit?: string}; facts: string; factsDigest: string; submitMethod: FormMethod | null; world: 'ISOLATED' | 'MAIN'; events?: FieldEvent[]}
export interface Grant {
    id: string; session: AuthenticatedSession; policy: VerifiedPolicy; classes: ReadonlySet<CommandClass>; deadline: number;
    tabs: Map<string, OwnedTab>; documents: Map<string, BoundDocument>; observers: Map<string, OwnedObserver>; prepared: Map<string, PreparedTargets>;
    /** Handles of documents retired by navigation, replacement or close: `document-changed` (R7). */
    retired: Set<string>;
    /** An effect of this grant has an unknown outcome: every later effect is refused. */
    uncertain: boolean;
    inflight: number; waiters: (() => void)[]; closed: boolean; dropped: number;
}

/** Classes a grant may hold: those requested, intersected with the lane policy's classes. */
export function grantClasses(requested: readonly CommandClass[], policy: VerifiedPolicy): Set<CommandClass> | null {
    const allowed = new Set(policy.policy.classes);
    return requested.every(c => allowed.has(c)) ? new Set(requested) : null;
}
/** The pre-dispatch check of one command against its grant (checks 1, 2 and 6 of section 3, plus
 * the uncertainty fence). Tab, document and origin checks need the browser and follow. */
export function admitCommand(grant: Grant, frame: CommandFrame, session: AuthenticatedSession, now: number): PrimitiveErrorCode | null {
    if (grant.closed) return 'grant-unknown';
    if (grant.session !== session) return 'wrong-lane';
    if (now >= grant.deadline) return 'timeout';
    const needed = frame.command === 'dom.batch' && commandActs(frame.command, frame.params) ? 'act' : commandClass[frame.command];
    if (needed !== null && !grant.classes.has(needed)) return 'unauthorized-action';
    if (commandActs(frame.command, frame.params) && grant.uncertain) return 'effect-unknown';
    return null;
}
export function originOf(url: string | undefined): string | null {
    if (!url) return null;
    try { return new URL(url).origin; } catch { return null; }
}
/** A document the lane may bind or navigate to: one of the policy's documents. */
export function documentOriginAllowed(policy: VerifiedPolicy, url: string): boolean {
    const origin = originOf(url);
    return origin !== null && new URL(url).protocol === 'https:' && policy.policy.documents.includes(origin);
}
/** `path` is under a readable page-value path and overlaps no bindable path. */
export function pageValueAllowed(policy: VerifiedPolicy, path: readonly string[]): boolean {
    const under = (p: readonly string[], prefix: readonly string[]) => prefix.length <= p.length && prefix.every((k, i) => p[i] === k);
    const {readable, bindable} = policy.policy.pageValues;
    return readable.some(r => under(path, r)) && !bindable.some(b => under(path, b) || under(b, path));
}
