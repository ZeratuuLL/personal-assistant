/** Wake on connect failure (harness only; the extension is unchanged).
 *
 * After a reboot or Chrome restart, Chrome may not start the Hotels extension's MV3 service
 * worker at all (its alarm never fires), so nothing dials the command's listener. Opening one
 * of the extension's own pages makes Chrome start the extension: `bridge-wakeup.html` (the
 * extension's wake page) probes the published listener ports and messages the worker, which
 * then starts and dials. The page only reads the listener ports; it holds no token.
 *
 * Only the CLI entry installs a real opener (`open -a "Google Chrome"` on macOS); library and
 * test callers have none unless they inject one, so nothing else can open Chrome. The page is
 * opened at most once per process; every operation whose connect timed out waits for that one
 * attempt and retries its connect once, within `wakeRetryMs`. */
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

export const wakePagePath = 'bridge-wakeup.html';
/** The bounded extra connect window after the wake page was opened. */
export const wakeRetryMs = 20000;
export const wakeNote = 'The Hotels extension did not connect; opened its wake page in Chrome and retrying once.';
export const wakePageUrl = (extensionId: string) => `chrome-extension://${extensionId}/${wakePagePath}`;

/** Opens the wake page of this extension; resolves true when it was opened. */
export type ExtensionWake = (extensionId: string) => Promise<boolean>;
interface WakeConfiguration {open?: (url: string) => Promise<void>; note?: (line: string) => void}
const configured: WakeConfiguration = {};
let attempt: Promise<boolean> | undefined;

/** CLI entry only: enable the process-wide wake with a real opener and a note sink. */
export function configureExtensionWake(configuration: WakeConfiguration): void {
    Object.assign(configured, configuration);
    attempt = undefined;
}
/** The process-wide wake, or undefined when no opener is configured. */
export function defaultExtensionWake(): ExtensionWake | undefined {
    if (!configured.open) return undefined;
    const open = configured.open, note = configured.note;
    return extensionId => {
        attempt ??= (async () => {
            note?.(wakeNote);
            try { await open(wakePageUrl(extensionId)); return true; } catch { return false; }
        })();
        return attempt;
    };
}

const execFileAsync = promisify(execFile);
/** The CLI's opener: the user's Chrome on macOS (the installer's opener). Elsewhere it rejects. */
export async function openInChrome(url: string): Promise<void> {
    if (process.platform !== 'darwin') throw new Error('unsupported');
    await execFileAsync('open', ['-a', 'Google Chrome', url], {timeout: 15000});
}
