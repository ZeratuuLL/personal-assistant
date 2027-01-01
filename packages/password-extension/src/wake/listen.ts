/** Asks each site's port once a second whether anything listens there, because a failed WebSocket
 * would be reported as an error each time. A worker, because Chrome slows down a hidden page's timers.
 * Any answer counts, also one this page may not read; the connection itself proves who is there. */
import {connection, connectionFile, sources} from '../protocol.js';

const answers = (port: number) => fetch(`http://127.0.0.1:${port}/`, {method: 'HEAD', mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(1000)}).then(() => true, () => false);
async function look(): Promise<void> {
    // Read each time: the installer may still be writing it.
    const value: unknown = await (await fetch(connectionFile, {cache: 'no-store'})).json();
    if (connection(value)) await Promise.all(sources.map(async source => { if (await answers(value.ports[source])) postMessage({listening: source}); }));
}
const again = () => { void look().catch(() => {}).finally(() => setTimeout(again, 1000)); };
again();
