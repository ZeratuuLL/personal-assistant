/** Whether a hotel page refuses the saved login just submitted: the one rule for all chains, because a
 * refusal holds the login until it is saved again (flight-harness saved-login.ts). A site block says
 * nothing about the login, so its wording wins over everything else the page shows. */

/** The site blocks this visit. */
export const siteBlocked = /\baccess (?:to .{1,60} )?(?:is |was |has been )?denied\b|^forbidden\b|\brequest (?:was |has been )?(?:blocked|rejected)\b|\byou (?:are|were|have been) blocked\b|\b(?:don.t|do not) have permission to access\b/i;
/** The account is locked. */
export const accountLocked = /\baccount (?:(?:is|was|has been) )?(?:(?:temporarily|currently|now|permanently) )?(?:locked|suspended|disabled|deactivated)\b|\b(?:locked|suspended|disabled) your account\b|\blocked out\b/i;

const login = '\\b(?:e-?mail|user ?name|member(?:ship)? number|password|pin|credentials|(?:log|sign)[ -]?in)\\b';
const wrong = new RegExp(`\\b(?:incorrect|invalid)\\b.*${login}|${login}.*(?:\\b(?:incorrect|invalid)\\b|n.t match|\\bnot match|\\bnot recogni[sz]ed)|\\bwe (?:do not|don.t) recogni[sz]e\\b.*${login}`, 'i');
/** One sentence calls the email, username, member number, password or login details wrong. A sentence
 * about the device or browser is not about the login. */
export const loginRejected = {test: (text: string): boolean => text.split(/[.!?;](?:\s|$)|\s[\u2014\u2013-]\s/).some(sentence => wrong.test(sentence) && !/\b(?:device|browser)\b/i.test(sentence))};

/** The page's visible notices together. */
export const loginRefused = (notices: readonly string[]): boolean =>
    !notices.some(text => siteBlocked.test(text)) && notices.some(text => accountLocked.test(text) || loginRejected.test(text));
