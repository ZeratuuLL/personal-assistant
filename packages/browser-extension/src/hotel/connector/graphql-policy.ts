/** Bounded read-only GraphQL grammar, independent of the browser and provider engines.
 * Aliases affect response paths only. Authority is checked on expanded underlying
 * field paths AND registered argument/directive signatures; operation names alone
 * never grant authority. Unsupported syntax fails closed, including introspection.
 */
export interface GraphField { name: string; responseName: string; arguments: string; directives: string; children: Selection[] }
type Selection = GraphField | { spread: string } | { inline: string; children: Selection[] };
export interface ReadDocument { operation: string; variables: Record<string, string>; fields: {path: string; responsePath: string; arguments: string; directives: string; leaf: boolean}[] }
export function parseReadDocument(source: string): ReadDocument | null {
    try {
        if (typeof source !== 'string' || new TextEncoder().encode(source).length > 49152) return null;
        const tokens: string[] = [];
        const lex = /(?:[\s,\uFEFF]+|#[^\n\r]*|\.\.\.|[A-Za-z_][A-Za-z_0-9]*|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|"(?:[^"\\\x00-\x1f]|\\["\\/bfnrt]|\\u[0-9a-fA-F]{4})*"|[!$():=@\[\]{}|])/y;
        let offset = 0;
        while (offset < source.length) {
            lex.lastIndex = offset; const m = lex.exec(source); if (!m) return null;
            offset = lex.lastIndex; if (!/^[\s,\uFEFF#]/.test(m[0])) tokens.push(m[0]);
            if (tokens.length > 8192) return null;
        }
        let at = 0, selections = 0;
        const peek = () => tokens[at];
        const take = (expected?: string) => { const t = tokens[at++]; if (t === undefined || expected !== undefined && t !== expected) throw Error(); return t; };
        const name = () => { const n = take(); if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(n) || n.startsWith('__')) throw Error(); return n; };
        const usedVariables = new Set<string>();
        const value = (depth = 0): string => {
            if (depth > 24) throw Error();
            if (peek() === '$') { take(); const n = name(); usedVariables.add(n); return '$' + n; }
            if (peek() === '[') { take(); const items: string[] = []; while (peek() !== ']') items.push(value(depth + 1)); take(']'); return '[' + items.join(',') + ']'; }
            if (peek() === '{') { take(); const items: Record<string, string> = Object.create(null); while (peek() !== '}') { const n = name(); if (Object.hasOwn(items, n)) throw Error(); take(':'); items[n] = value(depth + 1); } take('}'); return '{' + Object.keys(items).sort().map(k => k + ':' + items[k]).join(',') + '}'; }
            const t = take(); if (!/^(?:[A-Za-z_][A-Za-z_0-9]*|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|"(?:[^"\\]|\\.)*")$/.test(t) || t.startsWith('__')) throw Error(); return t;
        };
        const args = () => {
            if (peek() !== '(') return '';
            take(); const items: Record<string, string> = Object.create(null);
            while (peek() !== ')') { const n = name(); if (Object.hasOwn(items, n)) throw Error(); take(':'); items[n] = value(); }
            take(')'); if (!Object.keys(items).length) throw Error();
            return Object.keys(items).sort().map(k => k + ':' + items[k]).join(',');
        };
        const directives = () => { let result = ''; const seen = new Set<string>(); while (peek() === '@') { take(); const n = name(); if (!['include', 'skip'].includes(n) || seen.has(n)) throw Error(); seen.add(n); result += '@' + n + '(' + args() + ')'; } return result; };
        const set = (depth = 0): Selection[] => {
            if (depth > 24) throw Error(); take('{'); const nodes: Selection[] = [];
            while (peek() !== '}') {
                if (++selections > 1024) throw Error();
                if (peek() === '...') {
                    take(); const n = name();
                    if (n === 'on') { const type = name(); nodes.push({inline: type, children: set(depth + 1)}); }
                    else nodes.push({spread: n});
                } else {
                    const first = name(); let field = first;
                    if (peek() === ':') { take(); field = name(); }
                    const arguments_ = args(), directives_ = directives();
                    nodes.push({name: field, responseName: first, arguments: arguments_, directives: directives_, children: peek() === '{' ? set(depth + 1) : []});
                }
            }
            take('}'); if (!nodes.length) throw Error(); return nodes;
        };
        take('query'); const operation = name(), variables: Record<string, string> = Object.create(null);
        const type = (depth = 0): string => { if (depth > 8) throw Error(); let t: string; if (peek() === '[') { take(); t = '[' + type(depth + 1); take(']'); t += ']'; } else t = name(); if (peek() === '!') { take(); t += '!'; } return t; };
        if (peek() === '(') { take(); while (peek() !== ')') { take('$'); const n = name(); take(':'); if (Object.hasOwn(variables, n)) throw Error(); variables[n] = type(); /* Defaults deliberately unsupported. */ } take(')'); }
        const roots = set(), fragments: Record<string, Selection[]> = Object.create(null);
        while (at < tokens.length) { take('fragment'); const n = name(); if (Object.hasOwn(fragments, n)) throw Error(); take('on'); name(); fragments[n] = set(); if (Object.keys(fragments).length > 32) throw Error(); }
        if ([...usedVariables].some(n => !Object.hasOwn(variables, n))) return null;
        const fields: ReadDocument['fields'] = [], usedFragments = new Set<string>(), responseFields = new Map<string, string>();
        const expand = (nodes: Selection[], path: string[], response: string[], stack: string[]) => {
            if (stack.length + path.length > 32) throw Error();
            for (const node of nodes) {
                if ('spread' in node) { if (stack.includes(node.spread) || !Object.hasOwn(fragments, node.spread)) throw Error(); usedFragments.add(node.spread); expand(fragments[node.spread]!, path, response, [...stack, node.spread]); }
                else if ('inline' in node) expand(node.children, path, response, [...stack, ':' + node.inline]);
                else {
                    const p = [...path, node.name], r = [...response, node.responseName], responsePath = r.join('.');
                    const signature = p.join('.') + '(' + node.arguments + ')' + node.directives;
                    if (responseFields.has(responsePath) && responseFields.get(responsePath) !== signature) throw Error();
                    responseFields.set(responsePath, signature);
                    fields.push({path: p.join('.'), responsePath, arguments: node.arguments, directives: node.directives, leaf: node.children.length === 0});
                    if (fields.length > 2048) throw Error();
                    if (node.children.length) expand(node.children, p, r, stack);
                }
            }
        };
        expand(roots, [], [], []);
        if (usedFragments.size !== Object.keys(fragments).length) return null;
        return {operation, variables, fields};
    } catch { return null; }
}
export function validateReadDocument(source: string, registered: string | readonly string[]): ReadDocument | null {
    if (typeof registered !== 'string') {
        for (const policy of registered) { const result = validateReadDocument(source, policy); if (result) return result; }
        return null;
    }
    const request = parseReadDocument(source), policy = parseReadDocument(registered);
    if (!request || !policy || request.operation !== policy.operation) return null;
    if (Object.entries(request.variables).some(([key, type]) => policy.variables[key] !== type)) return null;
    if (request.fields.some(f => !policy.fields.some(p => p.path === f.path && p.arguments === f.arguments && p.directives === f.directives && p.leaf === f.leaf))) return null;
    return request;
}
/** Maps serialized projection coordinates through the validated GraphQL aliases.
 * Numeric array coordinates must agree; aliases cannot invent export paths. */
export function graphResponsePathAllowed(document: ReadDocument, canonical: readonly (string | number)[], response: readonly (string | number)[] = canonical): boolean {
    if (canonical.length !== response.length || canonical[0] !== 'data' || response[0] !== 'data') return false;
    if (canonical.some((part, i) => typeof part === 'number' ? part !== response[i] : typeof response[i] !== 'string')) return false;
    const source = canonical.slice(1).filter(p => typeof p === 'string').join('.'), destination = response.slice(1).filter(p => typeof p === 'string').join('.');
    return source === '' ? destination === '' : document.fields.some(f => f.path === source && f.responsePath === destination);
}
