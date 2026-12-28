/** What the password extension keeps: its own identity, the one pinned worker, and the record of
 * what was already used. Everything lives in `chrome.storage.local`, because Chrome stops the
 * service worker at will and a use forgotten there could be repeated. */

/** The part of `chrome.storage.local` used here. */
export interface StorageArea {get(key: string): Promise<Record<string, unknown>>; set(values: Record<string, unknown>): Promise<void>}
/** Values are returned as stored; the reader checks them. */
export interface PasswordStore {
    readIdentity(): Promise<unknown>;
    writeIdentity(value: unknown): Promise<void>;
    readPin(): Promise<unknown>;
    writePin(value: unknown): Promise<void>;
    /** Records all keys as used and resolves true once they are stored. Resolves false, recording
     * nothing, when one was used before. */
    claim(keys: readonly string[]): Promise<boolean>;
}
const identityKey = 'passwordIdentityV1', pinKey = 'passwordPinV1', usedKey = 'passwordUsedV1';
/** Two per password entry. A ticket lives for minutes, so a dropped key can no longer be used. */
const usedEntries = 1024;

/** Create one per service worker: `claim` is atomic only within one store. */
export function passwordStore(area: StorageArea): PasswordStore {
    const read = async (key: string) => (await area.get(key))[key];
    let claims: Promise<unknown> = Promise.resolve();
    return {
        readIdentity: () => read(identityKey), writeIdentity: value => area.set({[identityKey]: value}),
        readPin: () => read(pinKey), writePin: value => area.set({[pinKey]: value}),
        claim(keys) {
            const next = claims.then(async () => {
                const value = await read(usedKey), used: unknown[] = Array.isArray(value) ? value : [];
                if (keys.some(key => used.includes(key))) return false;
                await area.set({[usedKey]: [...used, ...keys].slice(-usedEntries)});
                return true;
            });
            claims = next.catch(() => {});
            return next;
        },
    };
}
/** For tests. Copies like Chrome does, so a stored value is never shared. */
export function memoryArea(): StorageArea {
    const values = new Map<string, unknown>();
    return {
        get: async key => values.has(key) ? {[key]: structuredClone(values.get(key))} : {},
        set: async entries => { for (const [key, value] of Object.entries(entries)) values.set(key, structuredClone(value)); },
    };
}
