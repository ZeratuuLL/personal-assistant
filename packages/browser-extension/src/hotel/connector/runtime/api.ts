import type {HotelBrowserApi} from '../../runtime.js';
import type {IngressRuntime} from '../credentials/installation-ingress.js';

type Event<T> = {addListener(callback: T): void};
/** The Chrome surface the composed 1.0 worker uses (mocked in tests). */
export type RuntimeApi = Omit<HotelBrowserApi, 'storage' | 'alarms' | 'runtime'> & {
    storage: {
        local: {get(key: string): Promise<Record<string, unknown>>; set(value: Record<string, unknown>): Promise<void>; remove(key: string): Promise<void>};
        session: {get(key: string): Promise<Record<string, unknown>>; set(value: Record<string, unknown>): Promise<void>};
    };
    runtime: HotelBrowserApi['runtime'] & IngressRuntime['runtime'] & {
        onInstalled: Event<() => void>;
        onStartup: Event<() => void>;
        getContexts?(filter: {contextTypes: ['OFFSCREEN_DOCUMENT']; documentUrls: [string]}): Promise<unknown[]>;
    };
    alarms?: {
        get(name: string): Promise<unknown>;
        create(name: string, options: {periodInMinutes: number}): Promise<void>;
        onAlarm: Event<(alarm: {name: string}) => void>;
    };
    offscreen?: {createDocument(options: {url: string; reasons: ['WORKERS']; justification: string}): Promise<void>};
};
