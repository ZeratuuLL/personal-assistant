/** The one self-reload page (reload.html) for deliberate updates. The query names the
 * update the caller expects on disk, by exactly one of:
 * - `?build=<64-hex>`: the build digest embedded in worker.js (Hotels upgrades);
 * - `?version=<x.y.z>`: the manifest version (Flights updates).
 * It reloads the extension once when the disk copy matches; otherwise it does nothing. */
import type {ChromeApi} from '../chrome/api.js';
import {sharedChrome} from '../chrome/events.js';

declare const chrome: ChromeApi;
const {runtime, tabs} = sharedChrome(chrome);

/** The disk copy of a packaged file; the running worker and manifest may be older. */
async function disk(name: string, limit: number): Promise<string | undefined> {
    const response = await fetch(runtime.getURL(name), {cache: 'no-store', signal: AbortSignal.timeout(2000)});
    if (!response.ok) return;
    const text = await response.text();
    return text.length > limit ? undefined : text;
}
(async () => {
    const ownUrl = new URL(runtime.getURL('reload.html'));
    const requested = new URL(location.href);
    if (window !== window.top || ownUrl.hostname !== runtime.id ||
        requested.protocol !== ownUrl.protocol || requested.hostname !== ownUrl.hostname ||
        requested.pathname !== ownUrl.pathname) return;
    const keys = [...requested.searchParams.keys()].join(',');
    if (keys === 'build') {
        const build = requested.searchParams.get('build')!;
        if (!/^[a-f0-9]{64}$/.test(build)) return;
        // worker.js on disk embeds the release's build digest exactly once.
        if (!(await disk('worker.js', 16777216))?.includes(JSON.stringify(build))) return;
    } else if (keys === 'version') {
        const version = requested.searchParams.get('version')!;
        if (!/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(version)) return;
        const manifest = await disk('manifest.json', 32768);
        if (manifest === undefined || JSON.parse(manifest).version !== version) return;
        if (!Number.isInteger((await tabs.getCurrent())?.id)) return;
        // The semantic version does not identify the running bytes: setup can replace
        // extension code without changing it. Every explicitly requested activation
        // therefore performs one reload after validating the target disk manifest.
    } else return;
    // Chrome tears this page down during the reload; never retry from here.
    runtime.reload();
})().catch(() => {});
