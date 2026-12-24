/** Shared inputs for the browser-primitives policy tests: the packaged host permissions, a random
 * hex id and a Hilton source policy. */
import fs from 'node:fs';
import type {SourcePolicy} from '../../src/primitives/policy.js';

export const hostPermissions = (JSON.parse(fs.readFileSync(new URL('../../manifest.json', import.meta.url), 'utf8')) as {host_permissions: string[]}).host_permissions;
export const hex = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => b.toString(16).padStart(2, '0')).join('');
const origin = 'https://www.hilton.com';

export function hiltonPolicy(): SourcePolicy {
    return {version: 1, source: 'hilton', documents: [origin], classes: ['tab', 'read', 'act', 'observe', 'request', 'credential'],
        observe: [{id: 'search', origin, path: '/api/*', methods: ['GET', 'POST'], export: 'body', maxBodyBytes: 65536}],
        request: [{id: 'lookup', origin, path: '/api/*', methods: ['GET', 'POST'], headers: ['content-type'], credentials: 'same-origin', redirects: [], export: 'body', maxBodyBytes: 65536, bind: []}],
        pageValues: {readable: [], bindable: []}};
}
