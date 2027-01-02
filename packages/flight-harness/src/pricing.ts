/** The signed-out fallback's label (signed-out spec, orch78 2026-12-23): which account, if any, the
 * prices were read for. Only a proven sign-in for the requested profile is `signed_in`; everything
 * else is a visitor's price, said in one plain sentence. Expedia is never member-priced. */
export type PricingState = 'signed_in' | 'signed_out' | 'not_member_priced';
export type PricingReason = 'profile_verified' | 'no_profile' | 'visitor_requested' | 'sign_in_failed' | 'session_lost' | 'service_access';
export type SignInCause = 'not_set_up' | 'tab_closed' | 'timed_out' | 'not_accepted' | 'other_account' | 'unknown';
export interface PricingSession {
  state: PricingState;
  reason: PricingReason;
  /** With `sign_in_failed`; with `session_lost` only `other_account`. */
  cause?: SignInCause;
  /** The site refused the login saved for this airline profile (also when the person then signed in): the command that saves it again. */
  renew_saved_login?: string;
  /** Only without a proven sign-in, when the page already showed a signed-in account at no extra read. */
  site_shows_signed_in?: true;
}
export const signedIn: PricingSession = Object.freeze({state: 'signed_in', reason: 'profile_verified'});
/** No profile named and none saved for the source. */
export const noProfile: PricingSession = Object.freeze({state: 'signed_out', reason: 'no_profile'});
export const visitorRequested: PricingSession = Object.freeze({state: 'signed_out', reason: 'visitor_requested'});
/** The sign-in worked, and the account was no longer confirmed before the read finished: never a failed
 * sign-in, and no claim that the site signed anyone out (route-errors.ts puts several states together). */
export const sessionLost: PricingSession = Object.freeze({state: 'signed_out', reason: 'session_lost'});
/** The same, because the site then showed a different account. */
export const sessionLostToOther: PricingSession = Object.freeze({state: 'signed_out', reason: 'session_lost', cause: 'other_account', site_shows_signed_in: true});
export const memberPricingUnavailable: PricingSession = Object.freeze({state: 'not_member_priced', reason: 'service_access'});
/** `session` of an airline profile whose saved login the site refused. */
export function savedLoginRefused(session: PricingSession, source: string, profile: string): PricingSession {
  return {...session, renew_saved_login: `npm run flight -- auth enroll --source ${source} --profile ${profile}`};
}
export function signInFailed(cause: SignInCause, siteShowsSignedIn = false): PricingSession {
  return {state: 'signed_out', reason: 'sign_in_failed', cause, ...(siteShowsSignedIn ? {site_shows_signed_in: true as const} : {})};
}
const causes: Record<SignInCause, string> = {
  not_set_up: ' because this account is not set up on this Mac', tab_closed: ' because the sign-in tab was closed', timed_out: ' in time',
  not_accepted: ' because the site did not accept the sign-in', other_account: ' because a different account is signed in', unknown: '',
};
const renewNote = (command: string) => 'The site did not accept the login saved on this Mac, so searches no longer use it. Check the login by signing in on the site yourself, then save it again by running this in the Personal Assistant folder: ' + command;
const lostWords = (session: PricingSession) => 'Sign-in worked, but it could no longer be confirmed before the search finished' + (session.cause ? causes[session.cause] : '');
/** The one sentence for the result; none for a verified profile, unless its saved login was refused. */
export function pricingNote(session: PricingSession): string | undefined {
  if (session.state === 'signed_in') return session.renew_saved_login ? renewNote(session.renew_saved_login) : undefined;
  if (session.state === 'not_member_priced') return 'Expedia verified access to its search service; these prices are not presented as member prices.';
  let note = 'These prices were read without a confirmed sign-in, so treat them as prices for a visitor who is not signed in.';
  if (session.reason === 'no_profile') note += ' No account for this site is set up on this Mac.';
  if (session.reason === 'visitor_requested') note += ' Visitor prices were requested.';
  if (session.reason === 'sign_in_failed') note += ' Sign-in did not complete' + causes[session.cause ?? 'unknown'] + '.';
  if (session.reason === 'session_lost') note += ' ' + lostWords(session) + '.';
  if (session.site_shows_signed_in) note += ' The site appeared to be signed in to an account, so the prices may be that account\'s.';
  if (session.renew_saved_login) note += ' ' + renewNote(session.renew_saved_login);
  return note;
}
/** What a failed sign-in, or a session lost after one that worked, still has to say when the search that went on signed out returned no
 * results either: no prices, so none of the price sentence above. Undefined for any other session. */
export function failedSignInNote(session: PricingSession | undefined): string | undefined {
  if (session?.reason !== 'sign_in_failed' && session?.reason !== 'session_lost') return undefined;
  return (session.reason === 'session_lost' ? lostWords(session) : 'Sign-in did not complete' + causes[session.cause ?? 'unknown']) + ', so the search went on as a visitor who is not signed in. That visitor search did not return results, so no prices are given.' +
    (session.renew_saved_login ? ' ' + renewNote(session.renew_saved_login) : '');
}
/** The fixed first line of a search or return result: the closed words, parseable. */
export function pricingHeader(session: PricingSession): string {
  return ['Pricing:', session.state, session.reason, ...(session.cause ? [session.cause] : []), ...(session.site_shows_signed_in ? ['site_shows_signed_in'] : [])].join(' ');
}
