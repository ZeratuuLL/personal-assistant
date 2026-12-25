/** The one typed Chrome surface of the browser extension: the union of the calls made
 * by the flight worker (account/search tabs), the hotel runtime (lifecycle, executor,
 * pairing ingress, wake), and the hotel permission popup and reload pages. It declares
 * only calls those consumers make. Existing narrower
 * consumer interfaces (`TabsApi`, `HotelBrowserApi`, `RuntimeApi`) accept a value of
 * this type unchanged. */

export interface ChromeEvent<L extends (...args: any[]) => unknown> {
    addListener(listener: L): void;
    removeListener(listener: L): void;
}
export type ChromeTab = {
    id?: number;
    windowId?: number;
    openerTabId?: number;
    url?: string;
    pendingUrl?: string;
    status?: string;
    active?: boolean;
    frozen?: boolean;
    discarded?: boolean;
    autoDiscardable?: boolean;
};
export type ChromeWindow = {id?: number; type?: string; focused?: boolean; incognito?: boolean; state?: string; tabs?: ChromeTab[]};
type ChromeTabChange = {url?: string; status?: string};
export type ChromeSender = {id?: string; url?: string; origin?: string; frameId?: number; documentId?: string; tab?: ChromeTab};
export interface ChromePort {
    name: string;
    sender?: ChromeSender;
    postMessage(message: unknown): void;
    disconnect(): void;
    onMessage: ChromeEvent<(message: unknown) => void>;
    onDisconnect: ChromeEvent<() => void>;
}
export type ChromeMessageListener = (message: unknown, sender: ChromeSender, sendResponse: (value: unknown) => void) => boolean | void;
export type ChromeAlarm = {name: string; scheduledTime?: number; periodInMinutes?: number};
type ChromeContext = {contextType?: string; documentUrl?: string; tabId?: number; frameId?: number; documentId?: string};
type ChromeScriptTarget = {tabId: number; documentIds?: string[]; frameIds?: number[]};
export type ChromeScript<T> = {
    target: ChromeScriptTarget;
    injectImmediately?: boolean;
    world: 'MAIN' | 'ISOLATED';
    func: (...args: any[]) => T | Promise<T>;
    args: any[];
};
type ChromeScriptResult<T> ={result?: T; documentId?: string; frameId?: number};
type StorageArea = {
    get(key: string): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
    remove(key: string): Promise<void>;
};
type WindowType = 'normal' | 'popup' | 'panel' | 'app' | 'devtools';

export interface ChromeApi {
    tabs: {
        create(options: {windowId?: number; url?: string; active?: boolean}): Promise<ChromeTab>;
        update(id: number, options: {url?: string; active?: boolean}): Promise<ChromeTab>;
        get(id: number): Promise<ChromeTab>;
        /** Without the tabs permission Chrome hides other extensions' and unpermitted URLs. */
        query(options: {windowId?: number}): Promise<ChromeTab[]>;
        remove(id: number): Promise<void>;
        /** Extension pages only: the tab that shows the calling page. */
        getCurrent(): Promise<ChromeTab | undefined>;
        onCreated: ChromeEvent<(tab: ChromeTab) => void>;
        onUpdated: ChromeEvent<(id: number, change: ChromeTabChange, tab: ChromeTab) => void>;
        onRemoved: ChromeEvent<(id: number) => void>;
        onActivated: ChromeEvent<(info: {tabId: number; windowId: number}) => void>;
        /** A prerendered or back-forward-cached page took over the tab under a new ID. */
        onReplaced: ChromeEvent<(addedTabId: number, removedTabId: number) => void>;
    };
    windows: {
        /** No `populate`: window reads never carry tab metadata past a tab scope. */
        getAll(options: {windowTypes: WindowType[]}): Promise<ChromeWindow[]>;
        getLastFocused(options: {windowTypes: WindowType[]}): Promise<ChromeWindow>;
        update(id: number, options: {focused: true}): Promise<ChromeWindow>;
        create(options: {type: 'normal'; focused: false; incognito?: false; url: string}): Promise<ChromeWindow>;
    };
    scripting: {
        executeScript<T>(options: ChromeScript<T>): Promise<ChromeScriptResult<T>[]>;
    };
    /** Used only to give an emulated tab Chrome's focus emulation (primitives/executor.ts). */
    debugger: {
        attach(target: {tabId: number}, version: '1.3'): Promise<void>;
        sendCommand(target: {tabId: number}, method: 'Emulation.setFocusEmulationEnabled', params: {enabled: true}): Promise<unknown>;
        detach(target: {tabId: number}): Promise<void>;
        /** Chrome ended the session itself: `target_closed`, or `canceled_by_user` from its bar. */
        onDetach: ChromeEvent<(source: {tabId?: number}, reason: string) => void>;
    };
    permissions: {
        contains(options: {permissions?: string[]; origins?: string[]}): Promise<boolean>;
        request(options: {permissions?: string[]; origins?: string[]}): Promise<boolean>;
    };
    storage: {local: StorageArea; session: StorageArea};
    alarms: {
        get(name: string): Promise<ChromeAlarm | undefined>;
        create(name: string, options: {when?: number; periodInMinutes?: number}): Promise<void>;
        clear(name: string): Promise<boolean>;
        onAlarm: ChromeEvent<(alarm: ChromeAlarm) => void>;
    };
    offscreen: {
        createDocument(options: {url: string; reasons: ['WORKERS']; justification: string}): Promise<void>;
    };
    action: {
        setBadgeText(details: {text: string}): Promise<void>;
    };
    runtime: {
        readonly id: string;
        getURL(path: string): string;
        /** The packaged manifest: its `host_permissions` bound every primitive policy. */
        getManifest(): {host_permissions?: string[]};
        sendMessage(message: unknown): Promise<unknown>;
        reload(): void;
        getContexts(filter: {contextTypes: string[]; documentUrls?: string[]; tabIds?: number[]}): Promise<ChromeContext[]>;
        onInstalled: ChromeEvent<(details: {reason: string; previousVersion?: string}) => void>;
        onStartup: ChromeEvent<() => void>;
        onMessage: ChromeEvent<ChromeMessageListener>;
        onConnect: ChromeEvent<(port: ChromePort) => void>;
    };
}
