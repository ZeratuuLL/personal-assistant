/** Front-tab turns: one source at a time may show its tab in the one Chrome window (r30 plan,
 * "Shared contract"). A source that needs its tab in front (a results page that draws only while
 * shown, a sign-in tab) takes a turn between page steps, shows its tab, reads, and gives the turn
 * back. With no turn it does not present: it reads hidden and keeps its coverage note.
 *
 * Four stable lock files under `<application folder>/runs/.locks/chrome/`, never unlinked, each
 * held by the profile lock helper (`flight-harness/scripts/profile_lock.py`), whose flock the
 * kernel releases when the helper exits, however it exits:
 * - `front.lock`: the turn itself, one holder, for one visible stretch (hold limit `holdMs`);
 * - `human.lock`: a sign-in's protection, taken under `front.lock` by `signInFront` and kept for
 *   `SIGN_IN_FRONT_MS` (or until the human wait ends); any turn that finds it held, a sign-in included, gives
 *   its turn back at once (`human`);
 * - `want-signin.lock`: held (shared) by a sign-in while it waits for `front.lock`; ordinary
 *   waiters skip their attempts while it is held, so the sign-in gets the next turn;
 * - `next.lock`: the turnstile of ordinary takes. An ordinary take holds it from before it tries
 *   `front.lock` until that try answers, so a source already waiting gets the front before one that
 *   asks later, a holder that gives the turn back and asks again at once included. A sign-in never
 *   takes it: it still gets the next turn through its claim, and the waiter at the head keeps its
 *   place for the turn after. Limit: it orders the head waiter only; with three or more sources the
 *   waiters behind the head still race for it. A ticket queue would give full first-come order; it
 *   is not built because only two sources were seen contending (live run on 891ffbef).
 *
 * Lock order: `want-signin.lock` (sign-in) or `next.lock` (ordinary), then `front.lock`, then the
 * non-blocking `human.lock` test. Every take is a bounded poll within the one `waitMs`.
 *
 * One value-free trace point per turn: step `front-turn`, cause `got`, `none`, `human` or `expired`,
 * counts `wait-ms` and `hold-ms`. */
import {spawn, type ChildProcess} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {trace, type TraceStage} from './request-trace.js';

/** How long a sign-in keeps the front once its tab is first shown: the one policy constant (the
 * user's A/B/C choice). C, the default: 60 s. A: the whole wait (`humanLoginWindowMs`). B: 3 s.
 * It starts at first show and is never renewed by a repeated notice. */
export const SIGN_IN_FRONT_MS = 60_000;
/** An ordinary turn's longest wait and longest hold (the 20 s page limit's visible stretch). */
export const frontTurnTiming = {waitMs: 18_000, holdMs: 20_000};

export type FrontTurnCause = 'got' | 'none' | 'human';
export interface FrontTurn {
    /** Whether this caller held the front when the take returned (its helper still holding it). */
    got: boolean;
    /** `got`; `none` (the wait ended first, or it was cancelled); `human` (a sign-in holds the front). */
    cause: FrontTurnCause;
    waitedMs: number;
    /** When the turn's hold limit ends (epoch ms; 0 with no turn): a command sent in the turn is bounded
     * within it, so it does not outlive the turn. */
    until: number;
    /** Whether the turn is still held now: not given back, its hold limit not reached, its helper alive. */
    held(): boolean;
    /** Gives the turn back (idempotent; also run on cancel). Writes the turn's trace point once. */
    release(): Promise<void>;
}
/** A sign-in's show (`signInFront`): `protected` once its tab was shown under a confirmed protection;
 * otherwise nothing was shown and the caller takes another turn. */
export interface SignInShow {protected: boolean; release(): Promise<void>}
export interface FrontTurnCall {source: string; operation: string; stage?: TraceStage}
export interface FrontTurnOptions {
    waitMs?: number;
    holdMs?: number;
    /** A sign-in: holds `want-signin.lock` while waiting (another held protection still refuses it, `human`). */
    priority?: boolean;
    /** Abort gives the turn back, or ends the wait as `none`. */
    signal?: AbortSignal;
    /** The lock folder (tests); defaults to `frontTurnDirectory()`. */
    directory?: string;
}

/** `<application folder>/runs/.locks/chrome`, beside the trace folder (`PA_TRACE_HOME` moves both in tests). */
export function frontTurnDirectory(): string {
    const store = process.env.PA_TRACE_HOME;
    const root = store ? path.join(path.dirname(store), 'runs')
        : path.join(os.homedir(), 'Library', 'Application Support', 'Personal Assistant', 'runs');
    return path.join(root, '.locks', 'chrome');
}

const repository = fileURLToPath(new URL('../../', import.meta.url));
const helper = path.join(repository, 'packages', 'flight-harness', 'scripts', 'profile_lock.py');
const localUv = path.join(os.homedir(), '.local', 'bin', 'uv');

/** One helper process holding (or waiting for) one lock: `answer` is its first line. `live()`: the
 * helper has not exited and no `end()` was asked for, so a lock it answered LOCKED for is still held. */
interface Hold {answer: Promise<string>; gone: Promise<void>; exited(): boolean; live(): boolean; end(): Promise<void>}
function hold(file: string, args: string[]): Hold {
    const child: ChildProcess = spawn(fs.existsSync(localUv) ? localUv : 'uv',
        ['run', '--no-sync', 'python', helper, file, String(process.pid), ...args],
        {cwd: repository, stdio: ['pipe', 'pipe', 'ignore']});
    child.stdin!.on('error', () => {});
    let exited = false, ending = false;
    const gone = new Promise<void>(resolve => {
        child.once('error', () => { exited = true; resolve(); });
        child.once('exit', () => { exited = true; resolve(); });
    });
    const answer = new Promise<string>(resolve => {
        let output = '';
        const read = (chunk: Buffer) => {
            output += chunk.toString();
            if (output.includes('\n')) { child.stdout!.off('data', read); resolve(output.split('\n')[0]!.trim()); }
        };
        child.stdout!.on('data', read);
        void gone.then(() => resolve(output.split('\n')[0]!.trim() || 'GONE'));
    });
    return {
        answer, gone, exited: () => exited, live: () => !exited && !ending,
        async end() {
            ending = true;
            if (!exited) child.stdin!.end();
            const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
            await gone;
            clearTimeout(timer);
        },
    };
}

function lockFolder(directory: string): string {
    fs.mkdirSync(directory, {recursive: true, mode: 0o700});
    return directory;
}

/** Waits (at most `waitMs`) for the front. A refused or missed turn holds nothing. `got` only while the
 * helper still holds the lock: a cancel that crosses its LOCKED answer, or a helper already gone, is `none`. */
export async function frontTurn(call: FrontTurnCall, options: FrontTurnOptions = {}): Promise<FrontTurn> {
    const {waitMs = frontTurnTiming.waitMs, holdMs = frontTurnTiming.holdMs, priority = false, signal} = options;
    const directory = lockFolder(options.directory ?? frontTurnDirectory());
    const file = (name: string) => path.join(directory, name);
    const began = Date.now(), helpers: Hold[] = [];
    const cancel = () => { for (const helper of helpers) void helper.end(); };
    signal?.addEventListener('abort', cancel, {once: true});
    // The sign-in's claim lasts only while it waits; ordinary waiters yield to it. It is in place before
    // the front is tried, and an ordinary waiter tests it again once it has taken the front
    // (profile_lock.py), so a sign-in waits for at most the turn held when its claim was set.
    const want = priority ? hold(file('want-signin.lock'), ['--shared', '--wait-ms', String(waitMs)]) : undefined;
    if (want) { helpers.push(want); if (signal?.aborted) cancel(); await want.answer; }
    const remaining = () => String(Math.max(0, waitMs - (Date.now() - began)));
    // An ordinary take first waits its place at the turnstile, within the same wait; not reached: none.
    const next = priority ? undefined : hold(file('next.lock'), ['--wait-ms', remaining()]);
    let placed = true;
    if (next) { helpers.push(next); if (signal?.aborted) cancel(); placed = await next.answer === 'LOCKED' && next.live(); }
    const front = placed ? hold(file('front.lock'), ['--wait-ms', remaining(), '--hold-ms', String(holdMs),
        // A sign-in does not yield to its own claim; no take, a sign-in included, covers a held protection.
        ...priority ? [] : ['--yield-to', file('want-signin.lock')], '--refuse-if-held', file('human.lock')]) : undefined;
    if (front) helpers.push(front);
    if (signal?.aborted) cancel();
    const answer = front ? await front.answer : 'BUSY';
    // The turnstile goes back once the front answered, whatever the answer: the next waiter takes its place.
    await next?.end();
    await want?.end();
    const waitedMs = Date.now() - began, gotAt = Date.now();
    const point = (cause: string, heldMs: number) => trace({source: call.source, operation: call.operation, stage: call.stage ?? 'admission',
        step: 'front-turn', phase: 'point', cause, counts: {'wait-ms': waitedMs, 'hold-ms': heldMs}});
    if (answer !== 'LOCKED' || !front?.live()) {
        signal?.removeEventListener('abort', cancel);
        await front?.end();
        const cause: FrontTurnCause = answer === 'HELD' ? 'human' : 'none';
        point(cause, 0);
        return {got: false, cause, waitedMs, until: 0, held: () => false, release: async () => {}};
    }
    const turn = front;
    let released: Promise<void> | undefined;
    const release = () => released ??= (async () => {
        signal?.removeEventListener('abort', cancel);
        // A helper gone before release reached its hold limit (or was killed): the turn expired.
        const expired = turn.exited();
        await turn.end();
        point(expired ? 'expired' : 'got', Date.now() - gotAt);
    })();
    signal?.removeEventListener('abort', cancel);
    signal?.addEventListener('abort', () => { void release(); }, {once: true});
    return {got: true, cause: 'got', waitedMs, until: gotAt + holdMs, held: () => !released && turn.live(), release};
}

/** The sign-in's show, while it holds `turn` (a priority `frontTurn`): takes `human.lock`, shows the tab
 * (`present`) only once both that protection and the turn are confirmed held, then gives the front back.
 * The protection lasts `holdMs` from the show (the present's own time is not taken from the person) and
 * is returned for release when the human wait ends first; the helper's own limit, the present's bound
 * (one turn) beyond that, is its backstop. Not confirmed (another protection, or the turn already gone):
 * nothing is shown, the front is given back, and `protected` is false so the caller takes another turn.
 * A present that fails gives back both the protection and the front, then rethrows. */
export async function signInFront(turn: FrontTurn, present: () => Promise<void>, options: {holdMs?: number; directory?: string} = {}): Promise<SignInShow> {
    const directory = lockFolder(options.directory ?? frontTurnDirectory()), holdMs = options.holdMs ?? SIGN_IN_FRONT_MS;
    const human = hold(path.join(directory, 'human.lock'), ['--hold-ms', String(holdMs + frontTurnTiming.holdMs)]);
    if (await human.answer !== 'LOCKED' || !human.live() || !turn.held()) {
        await human.end();
        await turn.release();
        return {protected: false, release: async () => {}};
    }
    try { await present(); }
    catch (error) { await human.end(); throw error; }
    finally { await turn.release(); }
    const timer = setTimeout(() => { void human.end(); }, holdMs);
    timer.unref();
    let released: Promise<void> | undefined;
    return {protected: true, release: () => released ??= (clearTimeout(timer), human.end())};
}

/** The turn functions the harness calls; tests replace them (as `humanWaitTiming`). */
export const frontTurns = {take: frontTurn, signIn: signInFront};
