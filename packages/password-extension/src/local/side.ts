import {connect, type Client} from './client.js';
import {prepareStep} from './naming.js';
import {readInstallation, type Installation} from './state.js';
import type {OpenOptions, PasswordSide, Unavailable} from './types.js';

/** The extension's hidden page looks once a second, but Chrome may have to start it first, which its
 * alarm does every 30 s. */
export const connectMs = 35_000;
/** A frame ends with the fill and the click, inside the ticket's 90 s. */
const frameMs = 90_000;

/** Checks the installation, listens on the site's port and waits for the extension. Never throws. */
export async function openPasswordSide({source, signal, waitMs = connectMs}: OpenOptions): Promise<PasswordSide | Unavailable> {
    let installation: Installation | undefined;
    try { installation = readInstallation(); } catch { /* unreadable: as good as none */ }
    if (!installation) return {unavailable: 'not-installed'};
    if (!installation.installationId) return {unavailable: 'not-paired'};
    try { (await import('../../../credential-worker/src/prepared-recovery/channel.js')).requirePasswordWorker(); }
    catch { return {unavailable: 'worker-update-required'}; }
    const {connection: {token, ports}, extensionId, installationId} = installation;
    const client = await connect({source, port: ports[source], token, extensionId, signal, waitMs});
    return 'unavailable' in client ? client : passwordSide(client, source, installationId, signal);
}
export const passwordSide = (client: Client, source: PasswordSide['source'], installationId: string, signal: AbortSignal): PasswordSide => ({
    source, installationId,
    prepare: step => prepareStep(step, request => client.request('prepare', request, signal)),
    relay: (frame, signal) => client.request('frame', {frame}, signal, frameMs),
    close: () => client.close(),
});
