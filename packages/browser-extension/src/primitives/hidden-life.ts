/** The whole life of each grant's emulated tabs (`tab.create` with `focus: 'emulated'`), from
 * before Chrome creates the tab to its confirmed removal, for the `hidden` summary of
 * `grant.close`. It only records what Chrome reported: a tab keeps its record after it closes and
 * while its grant is closing, and events are matched by Chrome's tab id. */
import type {HiddenSummary} from './wire.js';

interface Life {id: number; removed: boolean; front: boolean; presented: boolean; detached: boolean; replaced: boolean}
interface Child {id: number; front: boolean; open: boolean}
/** `untracked`: creations still running, or that failed without saying whether a tab exists.
 * `unseen`: Chrome did not say whether a new tab was active. */
interface GrantLives {tabs: Life[]; children: Child[]; untracked: number; unseen: boolean}

export class HiddenLives {
    private readonly grants = new Map<string, GrantLives>();
    private creating = 0;
    /** Tabs activated while a creation runs: Chrome may report the activation before the new id. */
    private readonly early = new Set<number>();

    private life(id: number | undefined): Life | undefined {
        for (const {tabs} of this.grants.values()) { const found = tabs.find(t => t.id === id); if (found) return found; }
        return undefined;
    }
    private child(id: number): Child | undefined {
        for (const {children} of this.grants.values()) { const found = children.find(c => c.id === id); if (found) return found; }
        return undefined;
    }
    /** Runs one creation; `undefined` means it was refused before anything was created. */
    async create<T extends {tabId: number; active?: boolean}>(grant: string, open: () => Promise<T | undefined>): Promise<T | undefined> {
        const lives = this.grants.get(grant) ?? {tabs: [], children: [], untracked: 0, unseen: false};
        this.grants.set(grant, lives);
        this.creating++; lives.untracked++;
        try {
            const tab = await open();
            lives.untracked--;
            if (tab) {
                lives.tabs.push({id: tab.tabId, removed: false, front: tab.active === true || this.early.has(tab.tabId), presented: false, detached: false, replaced: false});
                if (tab.active === undefined) lives.unseen = true;
            }
            return tab;
        } finally { if (!--this.creating) this.early.clear(); }
    }
    /** Whether the grant ever asked for an emulated tab. */
    has(grant: string): boolean { return this.grants.has(grant); }
    /** False while an emulated creation is unaccounted for or an emulated tab may still be open. */
    allRemoved(grant: string): boolean { const lives = this.grants.get(grant); return !lives || !lives.untracked && lives.tabs.every(t => t.removed); }
    activated(id: number): void {
        if (this.creating) this.early.add(id);
        const tab = this.life(id) ?? this.child(id);
        if (tab) tab.front = true;
    }
    /** `chrome.tabs.onCreated`: a tab opened by an emulated tab. */
    opened(tab: {id?: number; openerTabId?: number; active?: boolean}): void {
        if (tab.id === undefined || tab.openerTabId === undefined) return;
        for (const lives of this.grants.values()) {
            if (!lives.tabs.some(t => t.id === tab.openerTabId)) continue;
            lives.children.push({id: tab.id, front: tab.active === true, open: true});
            if (tab.active === undefined) lives.unseen = true;
        }
    }
    removed(id: number): void {
        const tab = this.life(id), child = this.child(id);
        if (tab) tab.removed = true;
        if (child) child.open = false;
    }
    replaced(added: number, removed: number): void {
        const tab = this.life(removed), child = this.child(removed);
        if (tab) { tab.id = added; tab.replaced = true; }
        if (child) child.id = added;
    }
    detached(id: number): void { const tab = this.life(id); if (tab) tab.detached = true; }
    presented(id: number): void { const tab = this.life(id); if (tab) tab.presented = true; }
    /** Ends a grant's record, after the grant removed its tabs; `undefined` when it never asked for
     * an emulated tab. */
    end(grant: string): HiddenSummary | undefined {
        const lives = this.grants.get(grant);
        if (!lives) return undefined;
        this.grants.delete(grant);
        const tabs = (key: Exclude<keyof Life, 'id'>) => lives.tabs.filter(t => t[key]).length;
        return {created: lives.tabs.length, removed: tabs('removed'), front: tabs('front'), presented: tabs('presented'), detached: tabs('detached'), replaced: tabs('replaced'),
            childFront: lives.children.filter(c => c.front).length, complete: !lives.untracked && !lives.unseen && lives.children.every(c => !c.open)};
    }
}
