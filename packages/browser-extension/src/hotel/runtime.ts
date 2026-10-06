import type { HotelAccountFailure, HotelAccountStage } from './protocol.js';
import type { MarriottDestinationDiagnostic } from './providers/marriott/protocol.js';
import type { MarriottPriceUrlChange } from './providers/marriott/query.js';
import type { MarriottInjectionObservation } from './providers/marriott/protocol.js';
export type MarriottDestinationDocumentObservation = 'pending-navigation' | 'document-loading' | 'awaiting-stability' | 'tab-unavailable';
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
export interface HotelActivationPin {
    documentId: string;
    href: string;
}
// Bounded execution and cancellation are shared by the provider adapters.
export class HotelFlowError extends Error {
    constructor(readonly reason: HotelAccountFailure, readonly stage?: HotelAccountStage) { super(reason); }
}
export class MarriottDestinationFlowError extends HotelFlowError {
    constructor(readonly diagnostic: MarriottDestinationDiagnostic, readonly urlChange: MarriottPriceUrlChange | null = null) { super('site-changed'); }
}
export class MarriottPriceInjectionFlowError extends HotelFlowError {
    constructor(readonly observation: MarriottInjectionObservation, readonly replacementPin?: HotelActivationPin) { super('site-changed'); }
}
export function hotelPause(ms: number, signal: AbortSignal): Promise<void> {
    return hotelBounded(new Promise(resolve => setTimeout(resolve, ms)), ms + 1000, signal);
}
export async function hotelBounded<T>(operation: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort = () => { };
    try {
        return await Promise.race([
            operation,
            new Promise<never>((_, reject) => {
                abort = () => reject(new HotelFlowError('cancelled'));
                timer = setTimeout(() => reject(new HotelFlowError('timeout')), Math.max(1, ms));
                signal?.addEventListener('abort', abort, { once: true });
                if (signal?.aborted)
                    abort();
            }),
        ]);
    }
    finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
    }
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
