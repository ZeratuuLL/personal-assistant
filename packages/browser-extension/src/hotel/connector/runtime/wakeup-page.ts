/** R-compose offscreen wake page (bridge-wakeup.html). It reads only the ordinary
 * listener ports from the browser transport configuration (never using the
 * token), runs one packaged availability-probe worker per port, and tells the
 * service worker when a local connector listener appears. The worker then calls
 * ConnectorTransport.wake(); authentication still happens on the WebSocket. */
import {hotelBridgeConfigureType, validHotelBridgeWake} from '../../bridge-wakeup-protocol.js';
import {transportConfigurationFile} from './files.js';

declare const chrome: {runtime: {getURL(path: string): string; sendMessage(value: unknown): Promise<unknown>}};
async function ordinaryPorts(): Promise<number[]> {
    for (;;) {
        try {
            const response = await fetch(chrome.runtime.getURL(transportConfigurationFile), {cache: 'no-store'});
            const ports = response.ok ? (JSON.parse(await response.text()) as {discovery?: {ordinaryPorts?: unknown}}).discovery?.ordinaryPorts : undefined;
            if (Array.isArray(ports) && ports.length && ports.every(port => Number.isSafeInteger(port) && port >= 1024 && port <= 65535)) return ports as number[];
        } catch { /* not delivered yet */ }
        await new Promise(resolve => setTimeout(resolve, 2000));
    }
}
void ordinaryPorts().then(ports => {
    for (const port of ports) {
        const probe = new Worker('bridge-wakeup-worker.js');
        probe.addEventListener('message', event => { if (validHotelBridgeWake(event.data)) void chrome.runtime.sendMessage(event.data).catch(() => {}); });
        probe.postMessage({type: hotelBridgeConfigureType, address: `ws://127.0.0.1:${port}/browser`});
    }
});
