export interface HotelTab {
    active?: boolean;
    id?: number;
    windowId?: number;
    openerTabId?: number;
    url?: string;
    pendingUrl?: string;
    status?: string;
}
export interface HotelWindow {
    id?: number;
    type?: string;
    focused?: boolean;
    state?: string;
    tabs?: HotelTab[];
}
export interface HotelSender {
    id?: string;
    url?: string;
    origin?: string;
    frameId?: number;
    documentId?: string;
    tab?: HotelTab;
}
export type HotelMessageListener = (message: unknown, sender: HotelSender, reply: (value: unknown) => void) => boolean | void;
export interface HotelBrowserApi {
    alarms?: {
        create(name: string, options: {
            when: number;
        }): Promise<void>;
        clear(name: string): Promise<boolean>;
        onAlarm: {
            addListener(callback: (alarm: {
                name: string;
            }) => void): void;
            removeListener(callback: (alarm: {
                name: string;
            }) => void): void;
        };
    };
    storage?: {
        local: {
            get(key: string): Promise<Record<string, unknown>>;
            set(value: Record<string, unknown>): Promise<void>;
        };
        session: {
            get(key: string): Promise<Record<string, unknown>>;
            set(value: Record<string, unknown>): Promise<void>;
        };
    };
    permissions: {
        contains(options: {
            permissions: string[];
            origins: string[];
        }): Promise<boolean>;
    };
    windows: {
        getAll(options: {
            windowTypes: [
                'normal'
            ];
        }): Promise<HotelWindow[]>;
        update(id: number, options: {
            focused: true;
        }): Promise<unknown>;
        create(options: {
            type: 'normal';
            focused: false;
            url: string;
        }): Promise<HotelWindow>;
    };
    tabs: {
        onCreated: {
            addListener(callback: (tab: HotelTab) => void): void;
            removeListener(callback: (tab: HotelTab) => void): void;
        };
        onUpdated?: {
            addListener(callback: (id: number, change: Record<string, unknown>, tab: HotelTab) => void): void;
            removeListener(callback: (id: number, change: Record<string, unknown>, tab: HotelTab) => void): void;
        };
        onRemoved?: {
            addListener(callback: (id: number) => void): void;
            removeListener(callback: (id: number) => void): void;
        };
        create(options: {
            windowId: number;
            url: string;
            active: false;
        }): Promise<HotelTab>;
        update(id: number, options: {
            url?: string;
            active?: true;
        }): Promise<HotelTab>;
        query(options: Record<string, never> | {
            windowId: number;
        }): Promise<HotelTab[]>;
        get(id: number): Promise<HotelTab>;
        remove(id: number): Promise<void>;
    };
    scripting: {
        executeScript<T>(options: HotelScript<T>): Promise<{
            result?: T;
            documentId?: string;
        }[]>;
    };
    runtime: {
        id: string;
        getURL(path: string): string;
        onMessage: {
            addListener(callback: HotelMessageListener): void;
            removeListener(callback: HotelMessageListener): void;
        };
    };
}
export type HotelScript<T> = {
    target: {
        tabId: number;
        documentIds?: string[];
        frameIds?: number[];
    };
    injectImmediately: true;
    world: 'MAIN' | 'ISOLATED';
    func: (...args: any[]) => T | Promise<T>;
    args: any[];
};
