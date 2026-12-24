/** The part of the shared Chrome layer (`../chrome/api.ts`) that hotel code uses. Every
 * shape here derives from `ChromeApi`; a `ChromeApi` value, the hotel tab scope included,
 * is accepted unchanged. */
import type {ChromeApi, ChromeEvent, ChromeMessageListener, ChromeScript, ChromeSender, ChromeTab} from '../chrome/api.js';

export type HotelScript<T> = ChromeScript<T> & {injectImmediately: true};
export type HotelTab = ChromeTab;
export type HotelSender = ChromeSender;
export type HotelMessageListener = ChromeMessageListener;
type Subscription<E> = E extends ChromeEvent<infer L> ? Pick<ChromeEvent<L>, 'addListener' | 'removeListener'> : never;
type Area = Pick<ChromeApi['storage']['local'], 'get' | 'set'>;

export interface HotelBrowserApi {
    alarms?: Pick<ChromeApi['alarms'], 'create' | 'clear'> & {onAlarm: Subscription<ChromeApi['alarms']['onAlarm']>};
    storage?: {local: Area; session: Area};
    permissions: Pick<ChromeApi['permissions'], 'contains'>;
    windows: ChromeApi['windows'];
    tabs: Pick<ChromeApi['tabs'], 'create' | 'update' | 'query' | 'get' | 'remove'> & {
        onCreated: Subscription<ChromeApi['tabs']['onCreated']>;
        onUpdated?: Subscription<ChromeApi['tabs']['onUpdated']>;
        onRemoved?: Subscription<ChromeApi['tabs']['onRemoved']>;
        onActivated?: Subscription<ChromeApi['tabs']['onActivated']>;
    };
    scripting: ChromeApi['scripting'];
    runtime: Pick<ChromeApi['runtime'], 'id' | 'getURL'> & {onMessage: Subscription<ChromeApi['runtime']['onMessage']>};
}
