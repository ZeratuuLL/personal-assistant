/** What local code and the password extension say to each other, and every name both use. Local code
 * imports this file too, so it only declares and computes.
 *
 * Local code listens on one loopback port per site and the extension dials in. The extension sends
 * `Hello`, the listener answers `Ready`, the extension `Proof`: each side proves it knows the
 * connection token, which is never sent. Then local code sends requests, any number at once, and
 * the extension answers each by its id:
 * - `prepare` finds the marked tab and the named fields, and returns the prepared record;
 * - `frame` carries one frame of the signed worker (`sealed.ts`) and returns the answer to it;
 * - `pair` carries one pairing message (`pairing.ts`), or asks for the current pin;
 * - `reload` restarts the extension from the files now in its folder.
 *
 * The extension notices a listener by a plain HTTP request to its port once a second, which needs an
 * answer, whatever it says. The same requests keep the extension running while a connection is open. */
import {hex, id, key, oneOf, randomHex, shape, text, unhex, type Ack, type Check, type Checked, type Offer, type Pin} from './sealed.js';
import type {PairingReply, PairingRequest} from './pairing.js';

/** The only pages a password may be filled into; the manifest's host permissions are built from this. */
export const sites = {
    alaska: ['https://www.alaskaair.com', 'https://auth0.alaskaair.com'],
    delta: ['https://www.delta.com', 'https://signin.delta.com'],
    united: ['https://www.united.com'],
    hilton: ['https://www.hilton.com'],
    ihg: ['https://www.ihg.com'],
    marriott: ['https://www.marriott.com'],
} as const satisfies Record<string, readonly string[]>;
export type Source = keyof typeof sites;
export const sources = Object.keys(sites) as Source[];
const source = oneOf(...sources);

/** Attributes on the page. Local code sets the first three through the browser extension, in the
 * order `field`, `tab`, `private`; the password extension sets `confirm`.
 * - `tab` on `<html>`, a fresh `id`: names the one tab that `prepare` means.
 * - `field` on a field, or on the parent of one that is withheld: used in the field selectors.
 * - `private` on `<html>`: from then on the browser extension withholds the inputs under it.
 * - `confirm` on each element that `prepare` resolved: local code reads it back through its own
 *   handles, and only when all are equal are these the elements it chose.
 * - `fill` is the extension's own, for the length of one fill in the page's world. */
export const marks = {tab: 'data-pa-tab', field: 'data-pa-field', private: 'data-pa-private', confirm: 'data-pa-confirm', fill: 'data-pa-fill'} as const;

// ---------- the extension folder ----------
/** Both are written by the installer; the extension only reads them. The first is a `Connection`,
 * the second a `PairingAuthority`, absent when no pairing is under way. */
export const connectionFile = 'connection.json', pairingFile = 'pairing.json';
const port: Check<number> = (v): v is number => Number.isInteger(v) && Number(v) >= 1024 && Number(v) <= 65535;
export const connection = shape({version: oneOf(1), token: key, ports: shape({alaska: port, delta: port, united: port, hilton: port, ihg: port, marriott: port})});
export type Connection = Checked<typeof connection>;
/** What the installer writes. Below the range macOS hands out by itself (49152 and up). */
export const ports: Connection['ports'] = {alaska: 47831, delta: 47832, united: 47833, hilton: 47834, ihg: 47835, marriott: 47836};
export const address = (port: number): string => `ws://127.0.0.1:${port}/password`;

// ---------- handshake ----------
/** `build` is the identity compiled into the extension that is running now. */
export const hello = shape({type: oneOf('hello'), version: oneOf(1), source, build: key, nonce: key});
export type Hello = Checked<typeof hello>;
const ready = shape({type: oneOf('ready'), nonce: key, proof: key});
export type Ready = Checked<typeof ready>;
const proof = shape({type: oneOf('proof'), proof: key});
export type Proof = Checked<typeof proof>;

const seal = async (token: string, side: 'local' | 'extension', hello: Hello, nonce: string) => {
    const k = await crypto.subtle.importKey('raw', unhex(token), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
    return hex(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(JSON.stringify(['pa-password-v1', side, hello.version, hello.source, hello.build, hello.nonce, nonce]))));
};
const equal = (a: string, b: string) => {
    let diff = a.length ^ b.length;
    for (let i = 0; i < a.length && i < b.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
};
export const newHello = (source: Source, build: string): Hello => ({type: 'hello', version: 1, source, build, nonce: randomHex(32)});
/** Local: the answer to a checked hello whose `source` is the one this port serves. */
export async function answerHello(token: string, hello: Hello): Promise<Ready> {
    const nonce = randomHex(32);
    return {type: 'ready', nonce, proof: await seal(token, 'local', hello, nonce)};
}
/** Extension: its own proof, or undefined when the listener does not know the token. */
export async function proveExtension(token: string, hello: Hello, message: unknown): Promise<Proof | undefined> {
    if (!ready(message) || !equal(message.proof, await seal(token, 'local', hello, message.nonce))) return undefined;
    return {type: 'proof', proof: await seal(token, 'extension', hello, message.nonce)};
}
/** Local: requests may be sent only after this is true. */
export const provenExtension = async (token: string, hello: Hello, ready: Ready, message: unknown): Promise<boolean> =>
    proof(message) && equal(message.proof, await seal(token, 'extension', hello, ready.nonce));

// ---------- requests ----------
const only = <const T>(value: T): Check<T> => (v): v is T => v === value;
const orNull = <T>(check: Check<T>): Check<T | null> => (v): v is T | null => v === null || check(v);
const flag: Check<boolean> = (v): v is boolean => typeof v === 'boolean';
const anything: Check<unknown> = (v): v is unknown => v !== undefined;
/** Selectors in the page's own document, each matching exactly one element. Which elements, and for
 * which step, local code decides. */
export interface Fields {username?: string; password?: string; submit?: string}
/** One value of the same kind for each named field, and nothing else; never only a button. */
const perField = (check: Check<string>): Check<Fields> => (v): v is Fields => typeof v === 'object' && v !== null && ('username' in v || 'password' in v) &&
    Object.entries(v).every(([role, value]) => ['username', 'password', 'submit'].includes(role) && check(value));
/** `native-set` sets each value at once, `keys` one character at a time. `world` is where the values
 * are set; `submit: 'click'` clicks the named button right after. */
const how = {mode: oneOf('native-set', 'keys'), submit: oneOf('click', 'none'), world: oneOf('ISOLATED', 'MAIN')};
export const prepareRequest = shape({type: oneOf('prepare'), id, mark: id, fields: perField(text(512)), ...how});
export type PrepareRequest = Checked<typeof prepareRequest>;
export const frameRequest = shape({type: oneOf('frame'), id, frame: anything});
export const pairRequest = shape({type: oneOf('pair'), id, message: anything});
export const reloadRequest = shape({type: oneOf('reload'), id});

/** Facts the signed worker decides on, in the browser extension's exact form; `check` is not used here. */
const word = text(2048, 0), target = {tag: word, type: word, autocomplete: word, inForm: flag};
const facts = shape({origin: word, top: flag, ...how, username: orNull(shape(target)), password: orNull(shape(target)), submitTarget: orNull(shape({...target, sameForm: flag})),
    form: shape({present: flag, actionOrigin: orNull(word), method: word, target: word, baseOrigin: word}), destination: word, check: only(null)});
export type CredentialFacts = Checked<typeof facts>;
const formMethod = orNull(oneOf('get', 'post', 'dialog'));
export type FormMethod = NonNullable<Checked<typeof formMethod>>;
/** `session`, `document` and `targets` are the ticket's `grant`, `document` and `targets`. The record
 * works for one fill and is gone when Chrome stops the service worker. */
export const prepared = shape({session: id, document: id, targets: id, facts, factsDigest: key, submitMethod: formMethod, confirm: perField(id)});
export type Prepared = Checked<typeof prepared>;
/** Why `prepare` refused; nothing was filled. `tab-not-found`: no tab, or more than one, of this site
 * carries the mark. `field-not-found`: a selector matches no element or several. `not-post`: the
 * browser would not send the form by POST with the named button. `hidden-tab`: a tab opened for a
 * hidden read. */
export type PrepareRefusal = 'tab-not-found' | 'hidden-tab' | 'field-not-found' | 'wrong-field-type' | 'not-post' | 'document-changed';

/** `message: {kind: 'pairing-state'}` asks for the pin, to compare it with the worker's. */
export interface PairingState {kind: 'pairing-state'; pin: Pin | null}
export interface Exchange {
    prepare: {request: Omit<PrepareRequest, 'type' | 'id'>; result: Prepared};
    frame: {request: {frame: unknown}; result: Offer | Ack};
    pair: {request: {message: PairingRequest | {kind: 'pairing-state'}}; result: PairingReply | PairingState};
    /** Answered before the restart; the new connection's `Hello` shows the build that then runs. */
    reload: {request: object; result: true};
}
/** Local code checks the `result` of `prepare` with `prepared`; the signed worker checks the others.
 * `code` is a `PrepareRefusal`, a `ChannelErrorCode`, or `internal-error`. A `frame` that was not
 * answered at all, or with `internal-error`, may have been carried out. */
const answer = shape({type: oneOf('reply'), id, ok: only(true), result: anything}), refusal = shape({type: oneOf('reply'), id, ok: only(false), code: text(40)});
export type Reply = Checked<typeof answer> | Checked<typeof refusal>;
export const reply: Check<Reply> = (v): v is Reply => answer(v) || refusal(v);
/** Longest message, in characters, in either direction. */
export const messageLimit = 64 * 1024;
