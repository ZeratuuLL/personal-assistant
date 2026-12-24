/** The part of the shared Chrome layer for the installation page: the one call only a
 * page makes (`runtime.connect`) and closing the page's own tab. It imports no code, so
 * that page's bundle carries no storage, identity or credential access. Other extension
 * pages use `sharedChrome`. */
import type {ChromeApi, ChromePort} from './api.js';

declare const chrome: {
    runtime?: {id?: string; getURL(path: string): string; connect(info: {name: string}): ChromePort};
    tabs?: Pick<ChromeApi['tabs'], 'getCurrent' | 'remove'>;
} | undefined;

/** Undefined outside an extension page. */
export function installationPageChrome() {
    if (typeof chrome === 'undefined' || !chrome?.runtime?.id) return;
    const {runtime, tabs} = chrome;
    return {
        runtime: {getURL: (path: string) => runtime.getURL(path), connect: (info: {name: string}) => runtime.connect(info)},
        closeOwnTab(): void {
            void tabs?.getCurrent().then(tab => tab?.id === undefined ? undefined : tabs.remove(tab.id)).catch(() => {});
        },
    };
}
