/** Which sites' passwords the password extension enters: `sites.json`, for example
 * `{"version": 1, "on": ["hilton"]}`. No file means none. */
import path from 'node:path';
import {sources, type Source} from '../protocol.js';
import {oneOf, shape, type Check} from '../sealed.js';
import {readPrivate, stateRoot, writePrivate} from './state.js';
import type {PasswordRoute} from './types.js';

export const sitesFile = (): string => path.join(stateRoot(), 'sites.json');
const list: Check<Source[]> = (v): v is Source[] => Array.isArray(v) && v.every(oneOf(...sources));
const sites = shape({version: oneOf(1), on: list});

/** Throws when there is a file that cannot be read as the list. */
export function sitesOn(): Source[] {
    const contents = readPrivate(sitesFile());
    if (contents === undefined) return [];
    const value: unknown = JSON.parse(contents);
    if (!sites(value)) throw new Error('sites.json is not valid');
    return value.on;
}
export function switchSite(source: Source, on: boolean): void {
    const now = new Set(sitesOn());
    if (on) now.add(source); else now.delete(source);
    writePrivate(sitesFile(), JSON.stringify({version: 1, on: sources.filter(source => now.has(source))}) + '\n');
}

/** Which extension enters this site's password. Read once per sign-in, before any channel is built.
 *
 * A file that is there but unreadable no longer says which sites were on, so every site counts as on:
 * at worst a person signs in by hand, and no password silently goes the old way. */
export function passwordRoute(source: string): PasswordRoute {
    if (!(sources as string[]).includes(source)) return 'browser-extension';
    try { return sitesOn().includes(source as Source) ? 'password-extension' : 'browser-extension'; }
    catch { return 'password-extension'; }
}
