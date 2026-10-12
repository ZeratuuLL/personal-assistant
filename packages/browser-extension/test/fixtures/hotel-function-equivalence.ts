// Ruling 4: generated and bundled injected-function text may differ only by
// formatting and verified, scope-consistent local-binding renaming, including
// shorthand expansion that preserves property keys. Anything else, including
// unsupported syntax or an unclassified difference, is a refusal.
import ts from 'typescript';
import path from 'node:path';

export interface Equivalence {ok: boolean; reason?: string; renames: string[]}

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
        else if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'eval') found = 'direct eval';
        else if (ts.isFunctionDeclaration(node) && !(ts.isBlock(node.parent) && ts.isFunctionLike(node.parent.parent))) found = 'block-level function declaration';
        else if (ts.isIdentifier(node) && reserved.has(node.text) && declarationName(node)) found = `binding named ${node.text}`;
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

const literalKinds = new Set([ts.SyntaxKind.StringLiteral, ts.SyntaxKind.NumericLiteral, ts.SyntaxKind.BigIntLiteral, ts.SyntaxKind.RegularExpressionLiteral,
    ts.SyntaxKind.NoSubstitutionTemplateLiteral, ts.SyntaxKind.TemplateHead, ts.SyntaxKind.TemplateMiddle, ts.SyntaxKind.TemplateTail]);

export function compareFunctionText(reference: string, candidate: string): Equivalence {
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
    const ok = walk(a.statements[0]!, b.statements[0]!);
    return {ok, ...(ok ? {} : {reason}), renames: [...renames].sort()};
}
