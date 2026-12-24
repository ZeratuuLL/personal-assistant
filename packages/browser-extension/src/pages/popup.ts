/** The toolbar popup (sites.html): hotel site access. `sites` is permission data: the label and
 * host-permission origin of each site the user may grant on click. It holds no page knowledge. */
import type {ChromeApi} from '../chrome/api.js';
import {sharedChrome} from '../chrome/events.js';

declare const chrome: ChromeApi;
const {permissions, runtime} = sharedChrome(chrome);
const sites = {ihg: {label: 'IHG', origin: 'https://www.ihg.com/*'}, marriott: {label: 'Marriott', origin: 'https://www.marriott.com/*'}};
const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const status = element('status');
for (const source of Object.keys(sites)) {
    const button = document.createElement('button');
    button.id = source;
    element('sites').append(button);
}

const requested = new URLSearchParams(location.search).get('source');
if (requested && Object.hasOwn(sites, requested)) {
    for (const source of Object.keys(sites)) if (source !== requested) element(source).hidden = true;
}
async function updateSites(): Promise<void> {
    for (const [source, {label, origin}] of Object.entries(sites)) {
        const button = element<HTMLButtonElement>(source), granted = await permissions.contains({origins: [origin]});
        button.disabled = granted;
        button.textContent = granted ? label + ' allowed' : 'Allow ' + label;
    }
}
for (const [source, {origin}] of Object.entries(sites)) element(source).addEventListener('click', async () => {
    try {
        const granted = await permissions.request({origins: [origin]});
        status.textContent = granted ? 'Site access allowed. The assistant can continue your hotel request.' : 'Site access was not granted.';
        void runtime.sendMessage({type: 'hotel-site-permission-result', source, granted});
        await updateSites();
    } catch { status.textContent = 'Chrome could not grant access. Check the extension’s site permissions.'; }
});

element('close').addEventListener('click', () => window.close());
void updateSites();
