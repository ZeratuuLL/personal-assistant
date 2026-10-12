// Ruling 4: generated and bundled injected-function text may differ only by
// formatting and verified, scope-consistent local-binding renaming, including
// shorthand expansion that preserves property keys. Anything else, including
// unsupported syntax or an unclassified difference, is a refusal.
import ts from 'typescript';
import path from 'node:path';

export interface Equivalence {ok: boolean; reason?: string; renames: string[]; escapes?: string[]; /** renames x->y where y occurs in the reference or x in the candidate (informational) */ unfresh?: string[]}

const options: ts.CompilerOptions = {allowJs: true, noEmit: true, noResolve: true, target: ts.ScriptTarget.ES2022, lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'], types: [], skipLibCheck: true};

/** Parse both texts as one function expression each, bound by one checker. */
function bind(reference: string, candidate: string) {
    const files = new Map([[path.resolve('/__equivalence__/reference.js'), `(${reference});\n`], [path.resolve('/__equivalence__/candidate.js'), `(${candidate});\n`]]);
    const host = ts.createCompilerHost(options), {getSourceFile, fileExists, readFile} = host;
    host.getSourceFile = (file, language, ...rest) => files.has(path.resolve(file)) ? ts.createSourceFile(file, files.get(path.resolve(file))!, language, true, ts.ScriptKind.JS) : getSourceFile.call(host, file, language, ...rest);
    host.fileExists = file => files.has(path.resolve(file)) || fileExists.call(host, file);
    host.readFile = file => files.get(path.resolve(file)) ?? readFile.call(host, file);
    const program = ts.createProgram([...files.keys()], options, host);
    const [a, b] = [...files.keys()].map(file => program.getSourceFile(file)!);
    return {program, checker: program.getTypeChecker(), a: a!, b: b!};
}

/** Identifier occurrences that are property keys or labels, not bindings. */
function keyPosition(node: ts.Identifier): boolean {
    const parent = node.parent;
    return (ts.isPropertyAccessExpression(parent) && parent.name === node) || (ts.isPropertyAssignment(parent) && parent.name === node)
        || ((ts.isMethodDeclaration(parent) || ts.isGetAccessorDeclaration(parent) || ts.isSetAccessorDeclaration(parent) || ts.isPropertyDeclaration(parent)) && parent.name === node)
        || (ts.isBindingElement(parent) && parent.propertyName === node) || ts.isMetaProperty(parent)
        || (ts.isLabeledStatement(parent) && parent.label === node) || ((ts.isBreakStatement(parent) || ts.isContinueStatement(parent)) && parent.label === node);
}

const reserved = new Set(['arguments', 'eval']);
const boundNames = (name: ts.BindingName): string[] => ts.isIdentifier(name) ? [name.text] : name.elements.flatMap(e => ts.isOmittedExpression(e) ? [] : boundNames(e.name));
const declarationName = (node: ts.Identifier): boolean => {
    const parent = node.parent as ts.Node & {name?: ts.Node};
    return (ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent) || ts.isFunctionDeclaration(parent) || ts.isFunctionExpression(parent)
        || ts.isClassDeclaration(parent) || ts.isClassExpression(parent)) && parent.name === node;
};
/** Constructs whose binding semantics the TypeScript binder does not model the
 * way sloppy-mode JavaScript runs them. The checker refuses rather than guesses. */
function unsupported(file: ts.SourceFile): string | undefined {
    let found: string | undefined;
    const visit = (node: ts.Node): void => {
        if (found) return;
        if (ts.isWithStatement(node)) found = 'with statement';
        // Any reference to eval (bare, parenthesized at any depth, comma/sequence,
        // aliased): direct eval can observe local names, so no renaming is sound.
        else if (ts.isIdentifier(node) && node.text === 'eval' && !keyPosition(node)) found = 'eval reference';
        else if (ts.isFunctionDeclaration(node) && !(ts.isBlock(node.parent) && ts.isFunctionLike(node.parent.parent))) found = 'block-level function declaration';
        else if (ts.isIdentifier(node) && reserved.has(node.text) && declarationName(node)) found = `binding named ${node.text}`;
        else if (ts.isFunctionLike(node) && node.parameters.some(p => p.initializer || !ts.isIdentifier(p.name)) && 'body' in node && node.body && ts.isBlock(node.body as ts.Node)) {
            // Non-simple parameters get their own environment; a body var/function of the same name is a separate binding.
            const params = new Set(node.parameters.flatMap(p => boundNames(p.name)));
            const redeclares = (n: ts.Node): boolean => {
                if (ts.isFunctionDeclaration(n) && n.name && params.has(n.name.text)) return true;
                if (ts.isFunctionLike(n) || ts.isClassLike(n)) return false;
                if (ts.isVariableDeclarationList(n) && !(n.flags & ts.NodeFlags.BlockScoped) && n.declarations.some(d => boundNames(d.name).some(x => params.has(x)))) return true;
                return !!ts.forEachChild(n, c => redeclares(c) || undefined);
            };
            if (ts.forEachChild(node.body as ts.Node, c => redeclares(c) || undefined)) found = 'parameter redeclared in the body of a function with non-simple parameters';
        }
        else if (ts.isVariableDeclarationList(node) && !(node.flags & ts.NodeFlags.BlockScoped)) {
            // Annex B: `var x` inside `catch (x)` initializes the catch binding, not the hoisted var.
            for (const declaration of node.declarations) for (const name of boundNames(declaration.name))
                for (let p: ts.Node | undefined = node.parent; p && !ts.isFunctionLike(p); p = p.parent)
                    if (ts.isCatchClause(p) && p.variableDeclaration && boundNames(p.variableDeclaration.name).includes(name)) found = 'var redeclares a catch parameter';
        }
        ts.forEachChild(node, visit);
    };
    visit(file);
    return found;
}

const unwrap = (node: ts.Expression): ts.Expression => ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node;
const functionLike = (node: ts.Node | undefined): boolean => !!node && ts.isExpression(node) && (n => ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isClassExpression(n))(unwrap(node));
const comparison = (node: ts.Node): boolean => ts.isBinaryExpression(node.parent) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken].includes(node.parent.operatorToken.kind);
const assignment = (node: ts.Node): node is ts.BinaryExpression => ts.isBinaryExpression(node) && [ts.SyntaxKind.EqualsToken, ts.SyntaxKind.BarBarEqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken, ts.SyntaxKind.AmpersandAmpersandEqualsToken].includes(node.operatorToken.kind);

/**
 * Renaming changes what `.name` (including inferred names), toString/String()/
 * template coercion of a local function, and engine error/stack text show. On one
 * text, with the set of names that are renamed, refuse if any of them may hold a
 * function or class and is used other than as a callee, as an argument to a
 * platform method/global (not a method the text defines), or as the source of a
 * function-valued alias; refuse any stack/callee introspection; and refuse any
 * use of a caught error other than comparison, instanceof, rethrow, platform-call
 * argument or a compared .message/.name/.code read. Page script that tampers with
 * MAIN-world builtins can still read callback names/text: that is the accepted
 * MAIN-world tampering class, and the names carry no data.
 */
/** The condition (an && chain) contains `[string literals].includes(<symbol>)`. */
function literalMember(condition: ts.Expression, symbol: ts.Symbol, checker: ts.TypeChecker): boolean {
    const c = unwrap(condition);
    if (ts.isBinaryExpression(c) && c.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return literalMember(c.left, symbol, checker) || literalMember(c.right, symbol, checker);
    return ts.isCallExpression(c) && ts.isPropertyAccessExpression(c.expression) && c.expression.name.text === 'includes' && ts.isArrayLiteralExpression(unwrap(c.expression.expression))
        && (unwrap(c.expression.expression) as ts.ArrayLiteralExpression).elements.every(e => ts.isStringLiteral(e)) && c.arguments.length === 1 && ts.isIdentifier(c.arguments[0]!) && checker.getSymbolAtLocation(c.arguments[0]!) === symbol;
}

export function observationHazard(file: ts.SourceFile, renamed: ReadonlySet<string>, checker: ts.TypeChecker): {hazard?: string; escapes: string[]} {
    const escapes: string[] = [];
    if (!renamed.size) return {escapes};
    const describe = (parent: ts.Node) => `${ts.SyntaxKind[parent.kind]}: ${parent.getText().replace(/\s+/g, ' ').slice(0, 72)}`;
    const definedKeys = new Set<string>(), functionValued = new Set<ts.Symbol>(), caught = new Set<ts.Symbol>();
    const symbolOf = (id: ts.Identifier) => ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id ? checker.getShorthandAssignmentValueSymbol(id.parent) : checker.getSymbolAtLocation(id);
    const mark = (id: ts.Identifier) => { const symbol = symbolOf(id); if (symbol) functionValued.add(symbol); };
    // Unresolved names are treated as possibly function-valued.
    const maybeFunction = (id: ts.Identifier) => { const symbol = symbolOf(id); return !symbol || functionValued.has(symbol); };
    const all: ts.Identifier[] = [];
    const collect = (node: ts.Node): void => {
        if ((ts.isPropertyAssignment(node) || ts.isMethodDeclaration(node) || ts.isPropertyDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node) || ts.isShorthandPropertyAssignment(node)) && node.name && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))) definedKeys.add(node.name.text);
        if (ts.isBinaryExpression(node) && assignment(node) && ts.isPropertyAccessExpression(node.left)) definedKeys.add(node.left.name.text);
        if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isFunctionExpression(node) || ts.isClassExpression(node)) && node.name) mark(node.name);
        if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) && ts.isIdentifier(node.name) && functionLike(node.initializer)) mark(node.name);
        if (assignment(node) && ts.isIdentifier(node.left) && functionLike(node.right)) mark(node.left);
        if (ts.isCatchClause(node) && node.variableDeclaration) { const names = (b: ts.BindingName): ts.Identifier[] => ts.isIdentifier(b) ? [b] : b.elements.flatMap(e => ts.isOmittedExpression(e) ? [] : names(e.name)); for (const id of names(node.variableDeclaration.name)) { const symbol = symbolOf(id); if (symbol) caught.add(symbol); } }
        if (ts.isIdentifier(node) && !keyPosition(node)) all.push(node);
        ts.forEachChild(node, collect);
    };
    collect(file);
    // Promise rejection handlers receive errors too.
    const visitHandlers = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ['catch', 'then'].includes(node.expression.name.text))
            for (const arg of node.arguments.slice(node.expression.name.text === 'then' ? 1 : 0)) { const f = unwrap(arg); if ((ts.isArrowFunction(f) || ts.isFunctionExpression(f)) && f.parameters[0] && ts.isIdentifier(f.parameters[0].name)) { const symbol = symbolOf(f.parameters[0].name); if (symbol) caught.add(symbol); } }
        ts.forEachChild(node, visitHandlers);
    };
    visitHandlers(file);
    let introspection: string | undefined;
    const scan = (node: ts.Node): void => {
        const key = ts.isPropertyAccessExpression(node) ? node.name.text : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined;
        if (key && ['stack', 'callee', 'caller'].includes(key)) introspection ??= `${key === 'stack' ? 'stack' : key} introspection`;
        if (ts.isIdentifier(node) && ['captureStackTrace', 'prepareStackTrace', 'stackTraceLimit'].includes(node.text)) introspection ??= 'stack introspection';
        ts.forEachChild(node, scan);
    };
    scan(file);
    if (introspection) return {hazard: introspection, escapes};
    const platformArgument = (id: ts.Node): boolean => {
        const call = id.parent;
        if (!(ts.isCallExpression(call) || ts.isNewExpression(call)) || !call.arguments?.includes(id as ts.Expression)) return false;
        const callee = unwrap(call.expression);
        if (ts.isPropertyAccessExpression(callee)) return !definedKeys.has(callee.name.text);
        // A free or platform-global callee (Promise, setTimeout, ...), never a local.
        if (ts.isIdentifier(callee)) { const symbol = symbolOf(callee); return !symbol || !(symbol.declarations ?? []).some(d => d.getSourceFile() === file); }
        return false;
    };
    // Aliases: `const g = f` makes g function-valued; iterate to a fixpoint.
    for (let changed = true; changed;) {
        changed = false;
        for (const id of all) if (maybeFunction(id)) {
            const parent = id.parent;
            const target = ts.isVariableDeclaration(parent) && parent.initializer === id && ts.isIdentifier(parent.name) ? parent.name : assignment(parent) && parent.right === id && ts.isIdentifier(parent.left) ? parent.left : undefined;
            const symbol = target && symbolOf(target);
            if (symbol && !functionValued.has(symbol)) { functionValued.add(symbol); changed = true; }
        }
    }
    const declaration = (id: ts.Identifier) => { const p = id.parent as ts.Node & {name?: ts.Node}; return (ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isBindingElement(p) || ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p) || ts.isClassDeclaration(p) || ts.isClassExpression(p)) && p.name === id; };
    // Tainted: function-valued bindings whose value's name or text may change
    // (a renamed binding, or anything aliased from one, renamed or not).
    const tainted = new Set<ts.Symbol>();
    let unresolvedRenamed = false;
    for (const id of all) if (renamed.has(id.text) && maybeFunction(id)) { const symbol = symbolOf(id); if (symbol) tainted.add(symbol); else unresolvedRenamed = true; }
    if (unresolvedRenamed) return {hazard: 'renamed name without a resolvable binding', escapes};
    // Text-changed functions: any local function or class whose source text contains
    // a renamed identifier (toString/String()/template would differ). The binding it
    // is stored in is tainted; any other escape is refused.
    const root = (file.statements[0] as ts.ExpressionStatement).expression as ts.ParenthesizedExpression;
    const changedText = (node: ts.Node): boolean => (ts.isIdentifier(node) && !keyPosition(node) && renamed.has(node.text)) || !!ts.forEachChild(node, c => changedText(c) || undefined);
    /** Every reference reads an entry only to call it, or writes an entry. */
    const local = (symbol: ts.Symbol) => (symbol.declarations ?? []).length > 0 && symbol.declarations!.every(d => d.getSourceFile() === file);
    const callOnly = (container: ts.Symbol): boolean => local(container) && all.filter(id => symbolOf(id) === container && !declaration(id)).every(id => entryCalled(id));
    const entryCalled = (holder: ts.Node): boolean => {
        const access = holder.parent;
        if (!((ts.isElementAccessExpression(access) || ts.isPropertyAccessExpression(access)) && access.expression === holder)) return false;
        if (assignment(access.parent) && access.parent.left === access) return true;
        return ts.isCallExpression(access.parent) && access.parent.expression === access;
    };
    /** A value stored as an entry of an object that is only ever indexed to call
     * an entry: `const values = {k: f}`, `values[k] = f`, or an object literal
     * returned by a local function whose results are only used that way. */
    const containerSafe = (position: ts.Node): boolean => {
        const parent = position.parent;
        if (assignment(parent) && parent.right === position && (ts.isElementAccessExpression(parent.left) || ts.isPropertyAccessExpression(parent.left)) && ts.isIdentifier(unwrap(parent.left.expression))) {
            const symbol = symbolOf(unwrap(parent.left.expression) as ts.Identifier);
            return !!symbol && callOnly(symbol);
        }
        if (!((ts.isPropertyAssignment(parent) && parent.initializer === position) || (ts.isShorthandPropertyAssignment(parent) && parent.name === position))) return false;
        let literal: ts.Node = parent.parent;
        while (ts.isParenthesizedExpression(literal.parent)) literal = literal.parent;
        const holder = literal.parent;
        if (ts.isVariableDeclaration(holder) && holder.initializer === literal && ts.isIdentifier(holder.name)) { const symbol = symbolOf(holder.name); return !!symbol && callOnly(symbol); }
        // Returned from a local function G (arrow body or return statement directly in G).
        const fn = ts.isArrowFunction(holder) && holder.body === literal ? holder : ts.isReturnStatement(holder) ? ts.findAncestor(holder, ts.isFunctionLike) : undefined;
        if (!fn) return false;
        let at: ts.Node = fn;
        while (ts.isParenthesizedExpression(at.parent)) at = at.parent;
        const bound = ts.isVariableDeclaration(at.parent) && at.parent.initializer === at && ts.isIdentifier(at.parent.name) ? at.parent.name : ts.isFunctionDeclaration(fn) ? fn.name : undefined;
        const g = bound && symbolOf(bound);
        if (!g) return false;
        return all.filter(id => symbolOf(id) === g && !declaration(id)).every(id => {
            const call = id.parent;
            if (!(ts.isCallExpression(call) && call.expression === id)) return false;
            if (ts.isVariableDeclaration(call.parent) && call.parent.initializer === call && ts.isIdentifier(call.parent.name)) { const r = symbolOf(call.parent.name); return !!r && callOnly(r); }
            return entryCalled(call);
        });
    };
    let hazardFound: string | undefined;
    /** Direct reads of a function's name/source: property reads other than
     * call/apply invocation, and string coercion. */
    const observationSink = (node: ts.Node): string | undefined => {
        const parent = node.parent;
        if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node) {
            const key = ts.isPropertyAccessExpression(parent) ? parent.name.text : undefined;
            if ((key === 'call' || key === 'apply') && ts.isCallExpression(parent.parent) && parent.parent.expression === parent) return undefined;
            return 'property read';
        }
        if (ts.isTemplateSpan(parent) || (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.PlusToken)) return 'string coercion';
        if (ts.isCallExpression(parent) && parent.arguments.includes(node as ts.Expression) && ts.isIdentifier(unwrap(parent.expression)) && (unwrap(parent.expression) as ts.Identifier).text === 'String') return 'string coercion';
        return undefined;
    };
    const visitFunctions = (node: ts.Node): void => {
        const isFunction = (ts.isFunctionLike(node) || ts.isClassLike(node)) && node !== root.expression && !ts.isClassLike(node.parent);
        if (isFunction && changedText(node)) {
            let position: ts.Node = node;
            while (ts.isParenthesizedExpression(position.parent)) position = position.parent;
            const parent = position.parent;
            const early = observationSink(position);
            if (early) hazardFound ??= `${early} of a text-changed function (${describe(parent)})`;
            const bound = (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name ? node.name
                : (ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent)) && parent.initializer === position && ts.isIdentifier(parent.name) ? parent.name
                : assignment(parent) && parent.right === position && ts.isIdentifier(parent.left) ? parent.left : undefined;
            const symbol = bound && symbolOf(bound);
            if (symbol) tainted.add(symbol);
            else if (containerSafe(position)) { /* stored only in a container whose entries are only ever called */ }
            else if (!(((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === position) || platformArgument(position)))
            {
                const sink = observationSink(position);
                if (sink) { hazardFound ??= `${sink} of a text-changed function (${describe(parent)})`; }
                else escapes.push('text-changed function ' + describe(parent));
            }
        }
        ts.forEachChild(node, visitFunctions);
    };
    visitFunctions(root.expression);
    if (hazardFound) return {hazard: hazardFound, escapes};
    for (let changed = true; changed;) {
        changed = false;
        for (const id of all) { const source = symbolOf(id); if (!source || !tainted.has(source)) continue;
            const parent = id.parent;
            const target = ts.isVariableDeclaration(parent) && parent.initializer === id && ts.isIdentifier(parent.name) ? parent.name : assignment(parent) && parent.right === id && ts.isIdentifier(parent.left) ? parent.left : undefined;
            const symbol = target && symbolOf(target);
            if (symbol && !tainted.has(symbol)) { tainted.add(symbol); changed = true; } }
    }
    for (const id of all) {
        const own = symbolOf(id);
        if (!own || !tainted.has(own) || declaration(id)) continue;
        const parent = id.parent;
        const directSink = observationSink(id);
        if (directSink) return {hazard: `${directSink} of renamed/text-changed function ${id.text} (${describe(parent)})`, escapes};
        if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && unwrap(parent.expression) === id) continue;
        if (ts.isParenthesizedExpression(parent) && (ts.isCallExpression(parent.parent) || ts.isNewExpression(parent.parent)) && unwrap(parent.parent.expression) === id) continue;
        if (platformArgument(id) || comparison(id) || containerSafe(id) || (assignment(parent) && parent.left === id)) continue;
        if ((ts.isVariableDeclaration(parent) && parent.initializer === id) || (assignment(parent) && parent.right === id && ts.isIdentifier(parent.left))) continue;
        escapes.push('tainted binding ' + describe(parent));
    }
    for (const id of all) {
        const symbol = symbolOf(id);
        if (!symbol || !caught.has(symbol) || declaration(id)) continue;
        const parent = id.parent;
        // Membership tests only: no platform call that could stringify or forward it.
        const membership = ts.isCallExpression(parent) && parent.arguments.includes(id) && ts.isPropertyAccessExpression(unwrap(parent.expression)) && ['includes', 'indexOf', 'has'].includes((unwrap(parent.expression) as ts.PropertyAccessExpression).name.text) && platformArgument(id);
        if (comparison(id) || (ts.isBinaryExpression(parent) && parent.left === id && parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword) || ts.isThrowStatement(parent) || membership) continue;
        if (ts.isPropertyAccessExpression(parent) && parent.expression === id && ['message', 'name', 'code'].includes(parent.name.text) && comparison(parent)) continue;
        if (ts.isParameter(parent) || (ts.isArrowFunction(parent) && parent.parameters.some(p => p.name === id))) continue;
        if (ts.isTypeOfExpression(parent)) continue;
        // `cond && [literals].includes(e) ? e : x` yields only one of those literals.
        if (ts.isConditionalExpression(parent) && parent.whenTrue === id && literalMember(parent.condition, symbol, checker)) continue;
        return {hazard: `caught error ${id.text} may expose engine text (${describe(parent)})`, escapes};
    }
    return {escapes};
}

const literalKinds = new Set([ts.SyntaxKind.StringLiteral, ts.SyntaxKind.NumericLiteral, ts.SyntaxKind.BigIntLiteral, ts.SyntaxKind.RegularExpressionLiteral,
    ts.SyntaxKind.NoSubstitutionTemplateLiteral, ts.SyntaxKind.TemplateHead, ts.SyntaxKind.TemplateMiddle, ts.SyntaxKind.TemplateTail]);

/** `fresh: true` additionally requires every rename x->y to be capture-free on
 * its own: y absent from the reference and x absent from the candidate. */
/** `escapes`: the pinned inventory of places (described on the reference text)
 * where a function whose name or text changes leaves the text's own analysis
 * (stored in an opaque structure or handed to page/platform code). Default: none. */
export function compareFunctionText(reference: string, candidate: string, {fresh = false, escapes: allowed = []}: {fresh?: boolean; escapes?: readonly string[]} = {}): Equivalence {
    const {program, checker, a, b} = bind(reference, candidate);
    const renames = new Set<string>();
    for (const file of [a, b]) {
        const diagnostics = program.getSyntacticDiagnostics(file);
        if (diagnostics.length) return {ok: false, reason: 'unsupported syntax: ' + ts.flattenDiagnosticMessageText(diagnostics[0]!.messageText, ' '), renames: []};
        const statement = file.statements[0];
        if (file.statements.length !== 1 || !statement || !ts.isExpressionStatement(statement) || !ts.isParenthesizedExpression(statement.expression) || !(ts.isFunctionExpression(statement.expression.expression) || ts.isArrowFunction(statement.expression.expression))) return {ok: false, reason: 'not a single function', renames: []};
        const semantic = program.getSemanticDiagnostics(file);
        if (semantic.length) return {ok: false, reason: 'invalid program: ' + ts.flattenDiagnosticMessageText(semantic[0]!.messageText, ' '), renames: []};
        const construct = unsupported(file);
        if (construct) return {ok: false, reason: 'unsupported construct: ' + construct, renames: []};
    }
    const forward = new Map<ts.Symbol, ts.Symbol>(), backward = new Map<ts.Symbol, ts.Symbol>();
    // Root-cause rule (review 2): renaming must be one simultaneous, injective
    // renaming of identifier *names* across the whole text (binding and reference
    // positions alike). Name resolution is by name equality within scopes, so an
    // injective name map preserves every resolution whatever the scope rules
    // (parameter vs body environments, Annex B, catch, hoisting); the binder's
    // per-symbol bijection below is kept as a second, independent check.
    const nameForward = new Map<string, string>(), nameBackward = new Map<string, string>();
    const sameName = (x: ts.Identifier, y: ts.Identifier): boolean => {
        const mapped = nameForward.get(x.text), reverse = nameBackward.get(y.text);
        if ((mapped !== undefined && mapped !== y.text) || (reverse !== undefined && reverse !== x.text)) return fail(`non-injective name renaming ${x.text}->${y.text} (also ${mapped ?? reverse})`, y);
        nameForward.set(x.text, y.text); nameBackward.set(y.text, x.text);
        return true;
    };
    let reason = '';
    const fail = (why: string, node: ts.Node) => { reason ||= `${why} at ${JSON.stringify(node.getText().slice(0, 80))}`; return false; };
    type Binding = {kind: 'local'; symbol: ts.Symbol} | {kind: 'free' | 'global'; name: string};
    const classify = (node: ts.Identifier, file: ts.SourceFile): Binding => {
        const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
        if (!symbol) return {kind: 'free', name: node.text};
        const declarations = symbol.declarations ?? [];
        if (declarations.length && declarations.every(d => d.getSourceFile() === file)) return {kind: 'local', symbol};
        if (declarations.some(d => d.getSourceFile() === file)) return {kind: 'free', name: '\0mixed:' + node.text};
        return {kind: 'global', name: node.text};
    };
    /** Same binding: locals map bijectively; free and global names must be identical. */
    const sameBinding = (x: ts.Identifier, y: ts.Identifier): boolean => {
        if (!sameName(x, y)) return false;
        const bx = classify(x, a), by = classify(y, b);
        if (bx.kind !== by.kind) return fail(`binding class ${bx.kind} vs ${by.kind}`, y);
        if (x.text !== y.text && (reserved.has(x.text) || reserved.has(y.text))) return fail('rename to or from arguments/eval', y);
        if (bx.kind !== 'local' || by.kind !== 'local') return (bx as {name: string}).name === (by as {name: string}).name && !(bx as {name: string}).name.startsWith('\0') || fail('free/global identifier renamed', y);
        const mapped = forward.get(bx.symbol), reverse = backward.get(by.symbol);
        if ((mapped && mapped !== by.symbol) || (reverse && reverse !== bx.symbol)) return fail('inconsistent local binding', y);
        forward.set(bx.symbol, by.symbol); backward.set(by.symbol, bx.symbol);
        if (x.text !== y.text) renames.add(`${x.text}->${y.text}`);
        return true;
    };
    const identifierPair = (x: ts.Identifier, y: ts.Identifier): boolean => {
        const kx = keyPosition(x), ky = keyPosition(y);
        if (kx !== ky) return fail('key/binding position mismatch', y);
        if (kx) return x.text === y.text || fail('property key or label changed', y);
        return sameBinding(x, y);
    };
    // Key-preserving shorthand expansion: {k} ~ {k: k2}; destructuring {k} ~ {k: k2}.
    const shorthand = (x: ts.Node, y: ts.Node): boolean | undefined => {
        // {__proto__} defines an own property; {__proto__: v} sets the prototype.
        const protoKey = (n: ts.Node) => (ts.isShorthandPropertyAssignment(n) || ts.isPropertyAssignment(n) || ts.isBindingElement(n)) && [n.name, (n as ts.BindingElement).propertyName].some(k => k && (ts.isIdentifier(k) || ts.isStringLiteral(k)) && k.text === '__proto__');
        if ((x.kind !== y.kind || (ts.isBindingElement(x) && ts.isBindingElement(y) && !!x.propertyName !== !!y.propertyName)) && (protoKey(x) || protoKey(y))) return fail('__proto__ shorthand expansion or contraction', y);
        if (ts.isShorthandPropertyAssignment(x) && ts.isPropertyAssignment(y)) {
            if (x.objectAssignmentInitializer || !ts.isIdentifier(y.name) || !ts.isIdentifier(y.initializer)) return fail('unclassified shorthand expansion', y);
            return (y.name.text === x.name.text || fail('shorthand key changed', y)) && sameBinding(x.name, y.initializer);
        }
        if (ts.isPropertyAssignment(x) && ts.isShorthandPropertyAssignment(y)) {
            if (y.objectAssignmentInitializer || !ts.isIdentifier(x.name) || !ts.isIdentifier(x.initializer)) return fail('unclassified shorthand contraction', y);
            return (y.name.text === x.name.text || fail('shorthand key changed', y)) && sameBinding(x.initializer, y.name);
        }
        if (ts.isBindingElement(x) && ts.isBindingElement(y) && !!x.propertyName !== !!y.propertyName) {
            const [short, long] = x.propertyName ? [y, x] : [x, y];
            if (!ts.isIdentifier(short.name) || !long.propertyName || !ts.isIdentifier(long.propertyName) || long.propertyName.text !== short.name.text) return fail('binding shorthand key changed', y);
            if (!!x.dotDotDotToken !== !!y.dotDotDotToken || !!x.initializer !== !!y.initializer) return fail('binding element shape changed', y);
            if (!ts.isIdentifier(long.name)) return fail('unclassified binding expansion', y);
            if (!(x === short ? sameBinding(short.name, long.name) : sameBinding(long.name, short.name as ts.Identifier))) return false;
            return !x.initializer || walk(x.initializer, y.initializer!);
        }
        return undefined;
    };
    // A shorthand property or object-pattern element without propertyName is
    // also a key: its local may not be renamed in place.
    const keyBinding = (node: ts.Node) => ts.isShorthandPropertyAssignment(node.parent) || (ts.isBindingElement(node.parent) && !node.parent.propertyName && ts.isObjectBindingPattern(node.parent.parent) && node.parent.name === node);
    const walk = (x: ts.Node, y: ts.Node): boolean => {
        if (ts.isIdentifier(x) && ts.isIdentifier(y) && keyBinding(x) && keyBinding(y) && x.text !== y.text) return fail('shorthand key renamed', y);
        const special = shorthand(x, y);
        if (special !== undefined) return special;
        if (x.kind !== y.kind) return fail(`syntax ${ts.SyntaxKind[x.kind]} vs ${ts.SyntaxKind[y.kind]}`, y);
        if (ts.isIdentifier(x)) return identifierPair(x, y as ts.Identifier);
        if (ts.isPrivateIdentifier(x)) return x.text === (y as ts.PrivateIdentifier).text || fail('private name changed', y);
        if (literalKinds.has(x.kind)) return x.getText() === y.getText() || fail('literal changed', y);
        const cx = x.getChildren(), cy = y.getChildren();
        if (cx.length !== cy.length) return fail('shape changed', y);
        if (!cx.length) return x.kind === y.kind;
        for (let i = 0; i < cx.length; i++) if (!walk(cx[i]!, cy[i]!)) return false;
        return true;
    };
    let ok = walk(a.statements[0]!, b.statements[0]!), escapesFound: string[] = [];
    if (ok) {
        const moved = [...nameForward].filter(([x, y]) => x !== y);
        const ra = observationHazard(a, new Set(moved.map(([x]) => x)), checker), rb = observationHazard(b, new Set(moved.map(([, y]) => y)), checker);
        const hazard = ra.hazard ?? rb.hazard;
        if (hazard) { ok = false; reason = 'name observability: ' + hazard; }
        else if (ra.escapes.length !== rb.escapes.length) { ok = false; reason = 'name observability: escape sets differ between texts'; }
        else { const unpinned = ra.escapes.filter(e => !allowed.includes(e)); if (unpinned.length) { ok = false; reason = 'name observability: unpinned escape ' + unpinned.join(' | '); } }
        escapesFound = ra.escapes;
    }
    const names = (file: ts.SourceFile) => { const found = new Set<string>(); const visit = (n: ts.Node): void => { if (ts.isIdentifier(n) && !keyPosition(n)) found.add(n.text); ts.forEachChild(n, visit); }; visit(file); return found; };
    const [inReference, inCandidate] = [names(a), names(b)];
    const unfresh = [...nameForward].filter(([x, y]) => x !== y && (inReference.has(y) || inCandidate.has(x))).map(([x, y]) => `${x}->${y}`).sort();
    if (ok && fresh && unfresh.length) return {ok: false, reason: 'rename target not fresh: ' + unfresh.join(', '), renames: [...renames].sort(), unfresh};
    return {ok, ...(ok ? {} : {reason}), renames: [...renames].sort(), unfresh, escapes: escapesFound};
}
