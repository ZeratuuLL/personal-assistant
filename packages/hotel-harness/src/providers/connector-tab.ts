import type {Handle, Params, Results} from '../../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorError, randomHex} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import type {ConnectorOperation} from './connector-observation.js';

type TabState = Results<'tab.state'>;
type TabHandle = Handle & {kind: 'tab'};

export const delay = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new ConnectorError('cancelled'));
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', onAbort); };
    const onAbort = () => { done(); reject(new ConnectorError('cancelled')); };
    const timer = setTimeout(() => { done(); resolve(); }, ms);
    signal.addEventListener('abort', onAbort, {once: true});
});
export const tabReady = (op: ConnectorOperation, tab: TabHandle, ready: 'interactive' | 'complete' = 'interactive'): Promise<TabState> => op.call('tab.wait', {tab, ready});
export const tabCreate = (op: ConnectorOperation, route: Params<'tab.create'>['route'], href: string): Promise<TabState> => op.call('tab.create', {route, href, intentId: randomHex()});
export const tabNavigate = (op: ConnectorOperation, tab: TabHandle, route: Params<'tab.navigate'>['route'], href: string): Promise<TabState> => op.call('tab.navigate', {tab, route, href, actionId: randomHex()});
