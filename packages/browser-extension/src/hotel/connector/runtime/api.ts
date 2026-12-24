import type {ChromeApi, ChromeEvent} from '../../../chrome/api.js';
import type {HotelBrowserApi} from '../../runtime.js';
import type {IngressRuntime} from '../credentials/installation-ingress.js';

type Listening<E> = E extends ChromeEvent<infer L> ? Pick<ChromeEvent<L>, 'addListener'> : never;
/** What the composed 1.0 worker needs from the shared Chrome layer. `ChromeApi` (and so
 * the context's shared view) is accepted unchanged; tests supply only these members. */
export type RuntimeApi = Omit<HotelBrowserApi, 'storage' | 'alarms' | 'runtime' | 'tabs'> & {
    /** The primitive executors follow a prerendered replacement on it. */
    tabs: HotelBrowserApi['tabs'] & {onReplaced: ChromeApi['tabs']['onReplaced']};
    storage: {
        local: ChromeApi['storage']['local'];
        session: Pick<ChromeApi['storage']['session'], 'get' | 'set'>;
    };
    runtime: HotelBrowserApi['runtime'] & IngressRuntime['runtime'] & {
        onInstalled: Listening<ChromeApi['runtime']['onInstalled']>;
        onStartup: Listening<ChromeApi['runtime']['onStartup']>;
        getContexts?: ChromeApi['runtime']['getContexts'];
        /** Its `host_permissions` bound every primitive policy. */
        getManifest: ChromeApi['runtime']['getManifest'];
    };
    alarms?: Pick<ChromeApi['alarms'], 'create'> & {get(name: string): Promise<unknown>; onAlarm: Listening<ChromeApi['alarms']['onAlarm']>};
    offscreen?: ChromeApi['offscreen'];
};
