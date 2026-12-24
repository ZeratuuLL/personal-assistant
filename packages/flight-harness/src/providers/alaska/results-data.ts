/** Alaska results data, kept to what the parsers read, before anything else sees it.
 *
 * The results page's data (GET /search/results/__data.json) is SvelteKit's payload: one
 * JSON value per line, each node or deferred chunk a reference table whose numbers point
 * at other entries. The extension used to keep a table only when its root object had
 * exactly the keys `searchOptions`, or `departureStation`, `arrivalStation` and `rows`
 * (flight-executor.ts `alaskaTable`). Its only recorded input has bare roots, while its
 * own test puts the account beside the search options (`{searchOptions, user}`), which
 * that filter drops: C2 then failed every live one-way parse (2026-12-19).
 *
 * Here a table is kept when its root names the search options, or the stations and rows,
 * and only the entries reachable from those keys survive, renumbered. Every other key of
 * the root (the account among them), every other node and every other line is dropped,
 * and identifier-like keys are skipped as the parser's own decoder skips them. Text that
 * does not decode is withheld entirely. */

/** Keys that never leave the payload: the parser's decoder skips the same ones. */
const privateKey = /id$|token|cookie|hash|session|url|traveler|account|email/i;
const maxEntries = 200_000;

type Table = unknown[];
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** The entries reachable from `roots` (keys of the table's root object), renumbered into a
 * new table whose root object has exactly those keys. Undefined when a reference is
 * malformed: the caller then withholds the line. */
function subtable(table: Table, roots: readonly string[]): Table | undefined {
    const root = table[0];
    if (!isObject(root) || !roots.every(key => Object.hasOwn(root, key) && Number.isInteger(root[key]))) return undefined;
    const out: Table = [null], index = new Map<number, number>();
    let failed = false;
    const visit = (ref: number, depth: number): number => {
        if (ref < 0) return ref; // devalue's special values (undefined, null, NaN, ...)
        if (depth > 40 || ref >= table.length || out.length > maxEntries) { failed = true; return -1; }
        const known = index.get(ref);
        if (known !== undefined) return known;
        const at = out.length; index.set(ref, at); out.push(null);
        const value = table[ref];
        if (Array.isArray(value)) out[at] = value.map(item => typeof item === 'number' && Number.isInteger(item) ? visit(item, depth + 1) : item);
        else if (isObject(value)) {
            const copy: Record<string, unknown> = {};
            for (const [key, item] of Object.entries(value)) {
                if (privateKey.test(key)) continue;
                copy[key] = typeof item === 'number' && Number.isInteger(item) ? visit(item, depth + 1) : item;
            }
            out[at] = copy;
        } else out[at] = value;
        return at;
    };
    const kept: Record<string, number> = {};
    for (const key of roots) kept[key] = visit(root[key] as number, 0);
    if (failed) return undefined;
    out[0] = kept;
    return out;
}
const optionsRoots = ['searchOptions'] as const, rowsRoots = ['departureStation', 'arrivalStation', 'rows'] as const;
/** The root keys a table is kept for, or undefined for a table the parsers never read. */
function recognised(table: unknown): readonly string[] | undefined {
    if (!Array.isArray(table) || !isObject(table[0])) return undefined;
    const root = table[0];
    if (Object.hasOwn(root, 'searchOptions')) return optionsRoots;
    if (rowsRoots.every(key => Object.hasOwn(root, key))) return rowsRoots;
    return undefined;
}

/** The results payload reduced to the search options and the flight rows; '' when any
 * line does not decode or a kept table has a malformed reference. */
export function alaskaResultsText(text: string): string {
    const lines: string[] = [];
    for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        let value: {type?: unknown; nodes?: unknown; data?: unknown; id?: unknown};
        try { value = JSON.parse(line); } catch { return ''; }
        if (value?.type === 'data' && Array.isArray(value.nodes)) {
            const nodes: unknown[] = [];
            for (const node of value.nodes as ({data?: unknown} | null)[]) {
                const roots = recognised(node?.data);
                if (!roots) { nodes.push({type: 'skip'}); continue; }
                const table = subtable(node!.data as Table, roots);
                if (!table) return '';
                nodes.push({type: 'data', data: table});
            }
            lines.push(JSON.stringify({type: 'data', nodes}));
        } else if (value?.type === 'chunk') {
            const roots = recognised(value.data);
            if (!roots) continue;
            const table = subtable(value.data as Table, roots);
            if (!table) return '';
            lines.push(JSON.stringify({type: 'chunk', ...Number.isSafeInteger(value.id) ? {id: value.id} : {}, data: table}));
        }
    }
    return lines.join('\n');
}

/** Return results: one object, of which only the stations and the rows are kept. */
export function alaskaReturnsText(text: string): string {
    let value: {departureStation?: unknown; arrivalStation?: unknown; rows?: unknown};
    try { value = JSON.parse(text); } catch { return ''; }
    if (typeof value?.departureStation !== 'string' || typeof value.arrivalStation !== 'string' || !Array.isArray(value.rows)) return '';
    return JSON.stringify({departureStation: value.departureStation, arrivalStation: value.arrivalStation, rows: value.rows});
}
