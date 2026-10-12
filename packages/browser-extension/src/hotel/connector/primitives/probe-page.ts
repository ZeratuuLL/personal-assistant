/** Fixed ISOLATED-world probes (no provider semantics): document pinning, a
 * bounded current-href read and the same-document check. Moved unchanged from
 * executor.ts (C1b-1, Ruling 7): they are generated injection entries, packaged
 * in the separate injections script, and must never enter the executor bundle
 * (the executor imports only their types). Each is serialized alone into the page. */
export const documentPinProbe = (expected: string) => window === window.top && location.href === expected;
export const currentHrefProbe = () => {
    if (window !== top || location.href.length > 8192 || new TextEncoder().encode(JSON.stringify(location.href)).length > 32768) return null;
    return location.href;
};
export const sameDocumentProbe = (href: string) => window === top && location.href === href;
