import {exactKeys} from '../../browser-extension/src/protocol.js';
import {pageStates, validAccountObservation, validAccountRequest, validAccountResult, validFormShape, validIdentityDiagnostic,
  type AccountMenuDiagnostic, type IdentityDiagnostic, type LoginCredential, type PageState} from './account-protocol.js';
import type {PageAction, PageInspection} from './account-protocol.js';
import {validId, type Id} from './ids.js';
import {define, neverSecret, observes, oneOf, smallResultBytes, type PageOperation} from './operations/guards.js';
import {deltaOperations} from './operations/delta.js';
import {unitedOperations} from './operations/united.js';
import {alaskaOperations} from './operations/alaska.js';
export {maxPageResultBytes, type PageOperation, type PageWorld} from './operations/guards.js';

// The closed set of page operations. Each names one page function packaged in the
// extension; the wire carries the name and these validated arguments, never code,
// a selector or an address. The extension runs the function at one pinned document
// of an owned tab and returns its value. What a value means, what to do next and
// whether to try again are decided locally.
//
// This file keeps the shared account and identity entries and the registry order.
// Airline search entries live in `operations/{delta,united,alaska}.ts`, which their
// owners extend without changing this file.

// What an identity page function returns, inside the extension only.
export type IdentityObservation = {state: 'authenticated'; identity: string} | {state: 'signed-out' | 'unavailable'};
// What travels instead: an operation-scoped handle that `identity.classify` and
// `identity.bind` accept. Equal handles are not implied by equal accounts.
export type SealedIdentity = {state: 'authenticated'; identity: Id} | {state: 'signed-out' | 'unavailable'};
type AccountSite = 'delta' | 'united';
type FillAction = 'identifier' | 'password';
type PlainAction = Exclude<PageAction, FillAction> | 'inspect-shape';
// The page function digests its remembered account with `salt`; the extension
// compares that digest with `identityDigest` and returns only the comparison.
type RememberedProof = {salt: string; identityDigest: string};
export type RememberedComparison = 'match' | 'mismatch' | null;
type RememberedPassword = {salt: string; identityDigest: string; password: string};

const digest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

const accountSite = oneOf<AccountSite>(['delta', 'united']);
const pageState = oneOf<PageState>(pageStates);
const plainActions = ['inspect', 'inspect-shape', 'open-login', 'sign-out', 'select-account'] as const satisfies readonly PlainAction[];
const plainAction = oneOf<PlainAction>(plainActions);
const fillAction = oneOf<FillAction>(['identifier', 'password']);
const accountActionActs = (action: string): boolean => action !== 'inspect' && action !== 'inspect-shape' && action !== 'remembered-proof';

// One authority for each of these bounds: the account request, result and
// diagnostic guards that already protect the same values.
const credential = (value: unknown): value is LoginCredential =>
  validAccountRequest({action: 'recover', source: 'delta', profile: 'p', credential: value, expected: null});
const unauthenticated = (value: unknown): boolean => exactKeys(value, ['state']) && (value.state === 'signed-out' || value.state === 'unavailable');
export const identityObservation = (value: unknown): value is IdentityObservation => unauthenticated(value) ||
  exactKeys(value, ['state', 'identity']) && value.state === 'authenticated' &&
  validAccountResult({status: 'authenticated', identity: value.identity, passwordAttempted: false});
const sealedIdentity = (value: unknown): value is SealedIdentity => unauthenticated(value) ||
  exactKeys(value, ['state', 'identity']) && value.state === 'authenticated' && validId(value.identity);
const menuDiagnostic = (value: unknown): value is AccountMenuDiagnostic => value !== null &&
  validAccountObservation({origin: 'allowed', identity: null, menu: value, sessionRequest: null, sessionRequestFailure: 'none'});
const accountPageValue = (value: unknown, action: string): boolean =>
  action === 'inspect-shape' ? pageInspection(value) : action === 'remembered-password' ? value === 'submitted' || value === 'unknown' : pageState(value);
const pageInspection = (value: unknown): value is PageInspection =>
  exactKeys(value, ['state', 'formShape']) && pageState(value.state) && (value.formShape === null || validFormShape(value.formShape));

// Account and identity entries; `delta-login-entry-unavailable` belongs to account recovery.
const accountOperations = {
  // Delta and United sign-in pages: classify the page, or perform one fixed form step.
  'account-page': define<
    [AccountSite, PlainAction] | [AccountSite, FillAction, LoginCredential] |
    [AccountSite, 'remembered-proof', null, RememberedProof] | [AccountSite, 'remembered-password', null, RememberedPassword],
    PageState | PageInspection | RememberedComparison
  >({
    world: 'ISOLATED', sources: ['delta', 'united'], maxResultBytes: smallResultBytes,
    args(value): value is [AccountSite, PlainAction] | [AccountSite, FillAction, LoginCredential] |
        [AccountSite, 'remembered-proof', null, RememberedProof] | [AccountSite, 'remembered-password', null, RememberedPassword] {
      if (!accountSite(value[0])) return false;
      if (value.length === 2) return plainAction(value[1]);
      if (value.length === 3) return fillAction(value[1]) && credential(value[2]);
      if (value.length !== 4 || value[2] !== null) return false;
      const remembered = value[3];
      if (value[1] === 'remembered-proof') return exactKeys(remembered, ['salt', 'identityDigest']) && digest(remembered.salt) && digest(remembered.identityDigest);
      return value[1] === 'remembered-password' && exactKeys(remembered, ['salt', 'identityDigest', 'password']) && digest(remembered.salt) &&
        digest(remembered.identityDigest) && typeof remembered.password === 'string' && remembered.password.length > 0 && remembered.password.length <= 4096;
    },
    result: (value, args): value is PageState | PageInspection | RememberedComparison =>
      args[1] === 'remembered-proof' ? value === null || value === 'match' || value === 'mismatch' : accountPageValue(value, args[1]),
    // The remembered-account digest stays in the extension, which compares it.
    page: (value, args) => args[1] === 'remembered-proof' ? value === null || digest(value) : accountPageValue(value, args[1]),
    acts: args => accountActionActs(args[1]),
    secret: args => args.length > 2 && args[1] !== 'remembered-proof',
  }),
  'alaska-account-page': define<[PlainAction] | [PlainAction, null] | [FillAction, LoginCredential], PageState | PageInspection>({
    world: 'ISOLATED', sources: ['alaska'], maxResultBytes: smallResultBytes,
    args(value): value is [PlainAction] | [PlainAction, null] | [FillAction, LoginCredential] {
      if (value.length === 1 || value.length === 2 && value[1] === null) return plainAction(value[0]);
      return value.length === 2 && fillAction(value[0]) && credential(value[1]);
    },
    result: (value, args): value is PageState | PageInspection => args[0] === 'inspect-shape' ? pageInspection(value) : pageState(value),
    acts: args => accountActionActs(args[0]),
    secret: args => args.length === 2 && args[1] !== null,
  }),
  // The website's own identity response, observed or read. The account identifier
  // stays in the extension: an authenticated result carries an identity handle.
  'airline-identity': define<[AccountSite, 'install' | 'read' | 'observe' | 'remove' | 'diagnose'], SealedIdentity | IdentityDiagnostic>({
    world: 'MAIN', sources: ['delta', 'united'], maxResultBytes: smallResultBytes, sealed: true,
    args: (value): value is [AccountSite, 'install' | 'read' | 'observe' | 'remove' | 'diagnose'] =>
      value.length === 2 && accountSite(value[0]) && oneOf(['install', 'read', 'observe', 'remove', 'diagnose'] as const)(value[1]),
    result: (value, args): value is SealedIdentity | IdentityDiagnostic =>
      args[1] === 'diagnose' ? validIdentityDiagnostic(value) : sealedIdentity(value),
    page: (value, args) => args[1] === 'diagnose' ? validIdentityDiagnostic(value) : identityObservation(value),
    acts: observes, secret: neverSecret,
  }),
  'alaska-identity': define<[], SealedIdentity>({
    world: 'MAIN', sources: ['alaska'], maxResultBytes: smallResultBytes, sealed: true,
    args: (value): value is [] => value.length === 0,
    result: (value): value is SealedIdentity => sealedIdentity(value),
    page: value => identityObservation(value),
    acts: observes, secret: neverSecret,
  }),
  'united-account-summary': define<[], SealedIdentity>({
    world: 'ISOLATED', sources: ['united'], maxResultBytes: smallResultBytes, sealed: true,
    args: (value): value is [] => value.length === 0,
    result: (value): value is SealedIdentity => sealedIdentity(value) && value.state !== 'signed-out',
    page: value => identityObservation(value) && value.state !== 'signed-out',
    acts: observes, secret: neverSecret,
  }),
  // Opens United's account menu when exactly one greeting control is present.
  'united-account-menu': define<[], AccountMenuDiagnostic>({
    world: 'ISOLATED', sources: ['united'], maxResultBytes: smallResultBytes,
    args: (value): value is [] => value.length === 0,
    result: (value): value is AccountMenuDiagnostic => menuDiagnostic(value),
    acts: () => true, secret: neverSecret,
  }),
  'delta-login-entry-unavailable': define<[], boolean>({
    world: 'ISOLATED', sources: ['delta'], maxResultBytes: smallResultBytes,
    args: (value): value is [] => value.length === 0,
    result: (value): value is boolean => typeof value === 'boolean',
    acts: observes, secret: neverSecret,
  }),
} as const;

// The wire order: account and identity entries, then Delta, United and Alaska.
export const pageOperations = {...accountOperations, ...deltaOperations, ...unitedOperations, ...alaskaOperations} as const;

export type PageOperationId = keyof typeof pageOperations;
export type PageArgs<I extends PageOperationId> = typeof pageOperations[I] extends PageOperation<infer A, unknown> ? A : never;
export type PageResult<I extends PageOperationId> = typeof pageOperations[I] extends PageOperation<readonly unknown[], infer R> ? R : never;
export const pageOperationIds = Object.keys(pageOperations) as PageOperationId[];
export function validPageOperationId(value: unknown): value is PageOperationId {
  return typeof value === 'string' && Object.hasOwn(pageOperations, value);
}
// The registry entry with its argument type erased, for code that has only a
// validated name. `args` must pass before `result`, `acts` or `secret` is used.
export function pageOperation(id: PageOperationId): PageOperation<readonly unknown[], unknown> {
  return pageOperations[id] as unknown as PageOperation<readonly unknown[], unknown>;
}
