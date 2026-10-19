/** Fixed ISOLATED-world probes (no provider semantics): document pinning, a
 * bounded current-href read, the same-document check and (2.10.1) the generic
 * exact-document readiness read. Moved unchanged from
 * executor.ts (C1b-1, Ruling 7): they are generated injection entries, packaged
 * in the separate injections script, and must never enter the executor bundle
 * (the executor imports only their types). Each is serialized alone into the page. */
/** Top frame, and the page at Chrome's reported href or on its same origin and path (the page
 * may rewrite its query or fragment in place before or after Chrome reports it). */
export const documentPinProbe = (expected: string) => {
    if (window !== window.top) return false;
    if (location.href === expected) return true;
    try { const u = new URL(expected); return expected.length <= 8192 && !u.username && !u.password && u.origin === location.origin && u.pathname === location.pathname; } catch { return false; }
};
export const currentHrefProbe = () => {
    if (window !== top || location.href.length > 8192 || new TextEncoder().encode(JSON.stringify(location.href)).length > 32768) return null;
    return location.href;
};
export const sameDocumentProbe = (href: string) => window === top && location.href === href;
/** 2.10.1: the generic readiness of the exact pinned document (dispatched with
 * documentIds). Top frame and current href first; then only the closed DOM
 * readyState value. No DOM walk, provider hook, page text, cookie or identity. */
export const documentReadyProbe = (expected: string) => {
    if (window !== window.top) return null;
    if (location.href !== expected) {
        try { const u = new URL(expected); if (expected.length > 8192 || u.username || u.password || u.origin !== location.origin || u.pathname !== location.pathname) return null; } catch { return null; }
    }
    const ready = document.readyState;
    return ready === 'loading' || ready === 'interactive' || ready === 'complete' ? ready : null;
};
