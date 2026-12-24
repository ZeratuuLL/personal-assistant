/** A site block on an airline sign-in page (r35, option (a)). Only the standard block page is
 * recognized: a visible top heading that reads exactly "Access Denied". Human-verification,
 * security-code and captcha text are not blocks: those pages stay with the person. A missed block
 * page falls through to the page's ordinary classification.
 *
 * A recognized block ends the account flow as `access-blocked`, which is never handed to the person
 * and is published as ACCESS_CHALLENGE. No text is recorded or returned. */
import {AccountTabError} from '../extension-runtime/account-tabs.js';

const blockHeading = /^access denied$/i;
const clean = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();

/** Whether any of the page's visible `h1` texts is the standard block heading. */
export function accessDeniedHeading(headings: readonly {text?: string | null; visible?: boolean}[]): boolean {
    return headings.some(h => h.visible !== false && blockHeading.test(clean(h.text)));
}
export const accessBlocked = () => new AccountTabError('access-blocked');
