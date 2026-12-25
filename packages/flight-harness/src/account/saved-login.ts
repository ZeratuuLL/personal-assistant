/** Whether a profile's saved airline password may be submitted, across separate searches.
 *
 * One small file in the profile's directory. It is written before a saved password is sent, so a
 * search that dies or loses the answer leaves it behind, and it is removed once the site accepted
 * the password. While it is there no search submits the saved password: the person is asked, and
 * without them the prices are a visitor's. Repeating a refused password on every search could lock
 * the account.
 * - `unclear`: sent, answer unknown (also when the site gave its form back without a message the
 *   harness knows). A later verified sign-in to this account removes it.
 * - `rejected`: the site's own message refused it. Only saving the login again
 *   (`auth enroll`, credential-accessor.ts) removes it; a sign-in by the person proves the account,
 *   not the saved password.
 * It holds no login, account or page text.
 *
 * The hotels (hotel-harness connector-run.ts) use `rejected` only: an unclear hotel sign-in recovers by
 * itself in the next search. `npm run hotel -- auth enroll` removes it. */
import fs from 'node:fs';
import path from 'node:path';
import {writePrivate} from '../../../hotel-state/src/private-file.js';

export type SavedLoginHold = 'unclear' | 'rejected';
const file = (directory: string) => path.join(directory, '.saved-login-hold.json');

/** The hold, or undefined when the saved password may be used. An unreadable file holds. */
export function savedLoginHold(directory: string): SavedLoginHold | undefined {
    let text: string;
    try { text = fs.readFileSync(file(directory), 'utf8'); }
    catch (error) { return (error as {code?: unknown}).code === 'ENOENT' ? undefined : 'unclear'; }
    try { return (JSON.parse(text) as {state?: unknown}).state === 'rejected' ? 'rejected' : 'unclear'; } catch { return 'unclear'; }
}
export function holdSavedLogin(directory: string, state: SavedLoginHold): void {
    writePrivate(file(directory), {version: 1, state, at: new Date().toISOString()}, () => { throw new Error('saved-login-hold'); });
}
export function releaseSavedLogin(directory: string): void { fs.rmSync(file(directory), {force: true}); }

/** The hold after a recovery that ended signed in. `accepted`: this recovery submitted the saved
 * password and nobody had to act. */
export const holdAfterSignIn = (hold: SavedLoginHold | undefined, accepted: boolean): SavedLoginHold | undefined =>
    hold === 'rejected' && !accepted ? 'rejected' : undefined;
