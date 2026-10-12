// Ruling 4: generated and bundled injected-function text may differ only by
// formatting and verified, scope-consistent local-binding renaming, including
// shorthand expansion that preserves property keys. Anything else, including
// unsupported syntax or an unclassified difference, is a refusal.
//
// Observability (Ruling 4 item 2): function names, source text and engine
// error/stack text can be observed, and equivalence proves nothing about them.
// When the texts differ at all the checker refuses by default: every place where
// a function whose text or name differs could be observed, every implicit route
// to one, and every read of engine error or stack text is an observation site.
// Only an exact inventory of pins, each with a written justification, accepts
// sites (see ObservationSite).
import ts from 'typescript';
import path from 'node:path';

/**
 * One observation site, described on the reference text. A pin matches a site
 * only when every field is equal, so a pin names exactly one site:
 * - rule: `reference` (a function or class whose source text or name differs,
 *   or an alias or instance of one, used outside the allowed contexts),
 *   `reflection` (an implicit route to such a value: this, arguments,
 *   new.target, .constructor, == or !=, .caller/.callee, stack hooks), or
 *   `error-text` (engine error or stack text: .message/.stack reads, caught,
 *   rejected or constructed errors used outside the allowed contexts);
 * - chain: the enclosing functions from the root, each by name or kind#index;
 * - statement: the full text of the innermost enclosing statement, or the full
 *   header of the innermost compound statement when the site is in its header;
 * - subject: the value or construct;
 * - context: the structural path outward to the callee (with argument index),
 *   destination or property;
 * - occurrence: 1-based position among sites whose other fields are all equal.
 */
export interface ObservationSite {rule: 'reference' | 'reflection' | 'error-text'; chain: string; statement: string; subject: string; context: string; occurrence: number}
/** A pinned site and why that use cannot observe the change in a way connector behaviour depends on. */
export interface ObservationPin extends ObservationSite {justification: string}
export interface Equivalence {ok: boolean; reason?: string; renames: string[]; /** every observation site (reference text); none when the texts are identical */ sites?: ObservationSite[]; /** renames x->y where y occurs in the reference or x in the candidate (informational) */ unfresh?: string[]}

const options: ts.CompilerOptions = {allowJs: true, noEmit: true, noResolve: true, target: ts.ScriptTarget.ES2022, lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'], types: [], skipLibCheck: true};
/** Library declarations are fixed inputs: parse them once per process. */
const libraries = new Map<string, ts.SourceFile | undefined>();

/** Parse both texts as one function expression each, bound by one checker. */
function bind(reference: string, candidate: string) {
    const files = new Map([[path.resolve('/__equivalence__/reference.js'), `(${reference});\n`], [path.resolve('/__equivalence__/candidate.js'), `(${candidate});\n`]]);
    const host = ts.createCompilerHost(options), {getSourceFile, fileExists, readFile} = host;
    host.getSourceFile = (file, language, ...rest) => {
        const resolved = path.resolve(file);
        if (files.has(resolved)) return ts.createSourceFile(file, files.get(resolved)!, language, true, ts.ScriptKind.JS);
        if (!libraries.has(resolved)) libraries.set(resolved, getSourceFile.call(host, file, language, ...rest));
        return libraries.get(resolved);
    };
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

// ---------------------------------------------------------------------------
// Observability inventory: refuse by default, accept by exact pins.

type Rule = ObservationSite['rule'];
interface RawSite {node: ts.Node; rule: Rule; category: string}

/** Values that carry their own source text (Function.prototype.toString) and name. */
const isFunctionValue = (node: ts.Node): boolean => ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node)
    || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node) || ts.isClassDeclaration(node) || ts.isClassExpression(node);
const rootFunction = (file: ts.SourceFile): ts.Node => ((file.statements[0] as ts.ExpressionStatement).expression as ts.ParenthesizedExpression).expression;
const outer = (node: ts.Node): ts.Node => { while (node.parent && ts.isParenthesizedExpression(node.parent)) node = node.parent; return node; };
const flat = (node: ts.Node) => node.getText().replace(/\s+/g, ' ');
const keyText = (name: ts.PropertyName): string => ts.isIdentifier(name) || ts.isPrivateIdentifier(name) ? name.text : ts.isStringLiteral(name) || ts.isNumericLiteral(name) ? JSON.stringify(name.text) : flat(name);
/** Assignments that store their right operand into an identifier (and evaluate to it). */
const storing = new Set([ts.SyntaxKind.EqualsToken, ts.SyntaxKind.BarBarEqualsToken, ts.SyntaxKind.AmpersandAmpersandEqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken]);
const assignmentOperator = (kind: ts.SyntaxKind) => kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
const strictEqualityOperators = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken]);
const literal = (node: ts.Node): boolean => ts.isStringLiteral(node) || ts.isNumericLiteral(node) || ts.isBigIntLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isRegularExpressionLiteral(node)
    || node.kind === ts.SyntaxKind.NullKeyword || node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword;
/** `===`/`!==` whose other operand is an identifier or a literal. */
const strictComparison = (parent: ts.Node, position: ts.Node): boolean => ts.isBinaryExpression(parent) && strictEqualityOperators.has(parent.operatorToken.kind)
    && (other => ts.isIdentifier(other) || literal(other))(unwrap(parent.left === position ? parent.right : parent.left));
/** An initializer whose value is stored into a plain identifier binding. */
const aliasInitializer = (parent: ts.Node, position: ts.Node): ts.Identifier | undefined =>
    (ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent)) && parent.initializer === position && ts.isIdentifier(parent.name) ? parent.name
        : ts.isBinaryExpression(parent) && storing.has(parent.operatorToken.kind) && parent.right === position && ts.isIdentifier(unwrap(parent.left)) ? unwrap(parent.left) as ts.Identifier : undefined;
const staticKey = (node: ts.Node): string | undefined => ts.isPropertyAccessExpression(node) ? node.name.text : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined;
/** Object literals that are destructuring-assignment targets. */
const assignmentPattern = (node: ts.Node): boolean => {
    const position = outer(node), parent = position.parent;
    if (!parent) return false;
    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.left === position) return true;
    if ((ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === position) return true;
    if (ts.isArrayLiteralExpression(parent) || ts.isSpreadElement(parent)) return assignmentPattern(parent);
    if ((ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent) || ts.isSpreadAssignment(parent)) && ts.isObjectLiteralExpression(parent.parent)) return assignmentPattern(parent.parent);
    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.right !== position) return assignmentPattern(parent);
    return false;
};
/** The key a destructuring element reads. */
const destructuredKey = (node: ts.Node): string | undefined => {
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) && !node.dotDotDotToken) {
        const key = node.propertyName ?? node.name;
        return ts.isIdentifier(key) || ts.isStringLiteral(key) ? key.text : undefined;
    }
    if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && ts.isObjectLiteralExpression(node.parent) && assignmentPattern(node.parent))
        return ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) ? node.name.text : undefined;
    return undefined;
};
const stackHooks = new Set(['captureStackTrace', 'prepareStackTrace', 'stackTraceLimit']);
/** Keys whose read reaches a function value without naming it, or engine text. */
const reflectiveKeys = new Set(['constructor', 'caller', 'callee', 'arguments']), errorKeys = new Set(['message', 'stack']);
/** A string literal that may name a property at run time: any string literal
 * except a static element-access key or a property name (reported as the read
 * itself, or a definition rather than a read). */
const keyLiteral = (node: ts.Node): string | undefined => {
    if (!(ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) return undefined;
    const parent = node.parent;
    if (ts.isElementAccessExpression(parent) && parent.argumentExpression === node) return undefined;
    if ((ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent) || ts.isMethodDeclaration(parent) || ts.isGetAccessorDeclaration(parent) || ts.isSetAccessorDeclaration(parent)) && parent.name === node) return undefined;
    if (ts.isBindingElement(parent) && parent.propertyName === node) return undefined;
    return node.text;
};
const errorConstructors = new Set(['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'EvalError', 'URIError', 'AggregateError', 'DOMException']);
const errorEvents = new Set(['error', 'unhandledrejection', 'rejectionhandled', 'messageerror']);
const errorEventHandlers = new Set(['onerror', 'onunhandledrejection', 'onrejectionhandled', 'onmessageerror']);

/** Implicit routes from code to a function value without naming it (rule 3). */
function reflectionConstruct(node: ts.Node): string | undefined {
    if (node.kind === ts.SyntaxKind.ThisKeyword) return 'this';
    if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.NewKeyword) return 'new.target';
    if (ts.isIdentifier(node) && node.text === 'arguments' && !keyPosition(node)) return 'arguments';
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsToken) return '==';
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsToken) return '!=';
    const key = staticKey(node) ?? destructuredKey(node);
    if (key !== undefined && (reflectiveKeys.has(key) || stackHooks.has(key))) return '.' + key;
    const literalKey = keyLiteral(node);
    if (literalKey !== undefined && (reflectiveKeys.has(literalKey) || stackHooks.has(literalKey))) return `${JSON.stringify(literalKey)} literal`;
    // Any other mention of a stack hook (a binding, a property definition); a member read is reported above.
    if (ts.isIdentifier(node) && stackHooks.has(node.text) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) && !(ts.isBindingElement(node.parent) && node.parent.propertyName === node)) return node.text;
    return undefined;
}
const containsReflection = (node: ts.Node): boolean => !!reflectionConstruct(node) || !!ts.forEachChild(node, child => containsReflection(child) || undefined);

/** The name a function value has: its own name, a method key, or the name
 * NamedEvaluation infers from the binding or key it is defined into. */
function functionName(node: ts.Node): string {
    if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isClassDeclaration(node) || ts.isClassExpression(node)) && node.name) return node.name.text;
    if (ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) return (ts.isGetAccessorDeclaration(node) ? 'get ' : ts.isSetAccessorDeclaration(node) ? 'set ' : '') + keyText(node.name);
    const position = outer(node), parent = position.parent;
    if (!parent) return '';
    const alias = aliasInitializer(parent, position);
    if (alias) return alias.text;
    if (ts.isShorthandPropertyAssignment(parent) && parent.objectAssignmentInitializer === position) return parent.name.text;
    if ((ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent)) && parent.initializer === position) return keyText(parent.name);
    return '';
}
const kindOf = (node: ts.Node) => ts.isArrowFunction(node) ? 'arrow' : ts.isClassLike(node) ? 'class' : ts.isMethodDeclaration(node) ? 'method' : ts.isGetAccessorDeclaration(node) ? 'getter' : ts.isSetAccessorDeclaration(node) ? 'setter' : 'function';
const enclosingFunction = (node: ts.Node): ts.Node | undefined => { for (let p = node.parent; p; p = p.parent) if (isFunctionValue(p)) return p; return undefined; };

/** The full text of the innermost statement, or the header of the innermost
 * compound statement when the node is in that header. */
function statementText(node: ts.Node): string {
    const text = node.getSourceFile().text;
    const header = (start: ts.Node, end: number) => text.slice(start.getStart(), end).trimEnd();
    for (let child = node, p = node.parent; p; child = p, p = p.parent) {
        if (ts.isIfStatement(p) && child === p.expression) return header(p, p.thenStatement.getFullStart());
        if (ts.isWhileStatement(p) && child === p.expression) return header(p, p.statement.getFullStart());
        if (ts.isDoStatement(p) && child === p.expression) return text.slice(p.statement.end, p.end).trim();
        if ((ts.isForStatement(p) || ts.isForOfStatement(p) || ts.isForInStatement(p)) && child !== p.statement) return header(p, p.statement.getFullStart());
        if (ts.isSwitchStatement(p) && child === p.expression) return header(p, p.caseBlock.getFullStart());
        if (ts.isCaseClause(p) && child === p.expression) return text.slice(p.getStart(), p.expression.end) + ':';
        if (ts.isCatchClause(p) && child === p.variableDeclaration) return header(p, p.block.getFullStart());
        if ((ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p) || ts.isArrowFunction(p) || ts.isMethodDeclaration(p)) && p.body && child !== p.body) return header(p, p.body.getFullStart());
        if (ts.isClassElement(p) && !ts.isMethodDeclaration(p) && !ts.isGetAccessorDeclaration(p) && !ts.isSetAccessorDeclaration(p) && !ts.isConstructorDeclaration(p)) return p.getText();
        if (ts.isClassLike(p) && ts.isClassElement(child)) return child.getText();
        if (ts.isVariableStatement(p) || ts.isExpressionStatement(p) || ts.isReturnStatement(p) || ts.isThrowStatement(p) || ts.isBreakStatement(p) || ts.isContinueStatement(p)) return p.getText();
    }
    return node.getText();
}

/** The structural path from a node outward to its callee, destination or property. */
function contextOf(node: ts.Node, label: (fn: ts.Node) => string): string {
    const parts: string[] = [];
    for (let at = node; ;) {
        at = outer(at);
        const p = at.parent;
        if (!p) { parts.push('root'); break; }
        if ((ts.isCallExpression(p) || ts.isNewExpression(p)) && p.expression !== at) { parts.push(`argument ${p.arguments!.indexOf(at as ts.Expression)} of ${ts.isNewExpression(p) ? 'new ' : ''}${flat(p.expression)}(…)`); break; }
        if (ts.isCallExpression(p)) { parts.push('callee'); break; }
        if (ts.isNewExpression(p)) { parts.push('constructor of new'); break; }
        if (ts.isTaggedTemplateExpression(p)) { parts.push(p.tag === at ? 'template tag' : 'tagged template'); break; }
        if (ts.isTemplateSpan(p)) { parts.push(`substitution ${p.parent.templateSpans.indexOf(p)} of template`); at = p.parent; continue; }
        if (ts.isArrayLiteralExpression(p)) { parts.push(`element ${p.elements.indexOf(at as ts.Expression)} of array`); at = p; continue; }
        if (ts.isSpreadElement(p)) { parts.push('spread'); at = p; continue; }
        if (ts.isPropertyAssignment(p) && p.initializer === at) { parts.push(`property ${keyText(p.name)} of object`); at = p.parent; continue; }
        if (ts.isShorthandPropertyAssignment(p) && p.name === at) { parts.push(`shorthand property ${p.name.text} of object`); at = p.parent; continue; }
        if (ts.isSpreadAssignment(p)) { parts.push('spread into object'); at = p.parent; continue; }
        if (ts.isObjectLiteralExpression(p)) { parts.push('member of object'); at = p; continue; }
        if (ts.isClassLike(p)) { parts.push(`member of class ${label(p)}`); break; }
        if (ts.isPropertyDeclaration(p) && p.initializer === at) { parts.push(`field ${keyText(p.name)} of class ${label(p.parent)}`); break; }
        if (ts.isConditionalExpression(p)) {
            if (p.condition === at) { parts.push('condition of ?:'); break; }
            parts.push(`${p.whenTrue === at ? 'true' : 'false'} branch of ?:`); at = p; continue;
        }
        if (ts.isBinaryExpression(p)) {
            const kind = p.operatorToken.kind, op = ts.tokenToString(kind) ?? ts.SyntaxKind[kind];
            if (assignmentOperator(kind)) { parts.push(p.right === at ? `assigned (${op}) to ${flat(p.left)}` : `target of ${op}`); break; }
            if ([ts.SyntaxKind.CommaToken, ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(kind)) { parts.push(`${p.left === at ? 'left' : 'right'} operand of ${op}`); at = p; continue; }
            parts.push(`${p.left === at ? 'left' : 'right'} operand of ${op} with ${flat(p.left === at ? p.right : p.left)}`); break;
        }
        if (ts.isPropertyAccessExpression(p) && p.expression === at) { parts.push(`property .${p.name.text}`); break; }
        if (ts.isElementAccessExpression(p)) { parts.push(p.expression === at ? `element [${flat(p.argumentExpression)}]` : `key of ${flat(p.expression)}[…]`); break; }
        if (ts.isReturnStatement(p)) { parts.push('return'); break; }
        if (ts.isArrowFunction(p) && p.body === at) { parts.push('arrow return'); break; }
        if (ts.isThrowStatement(p)) { parts.push('throw'); break; }
        if (ts.isAwaitExpression(p) || ts.isYieldExpression(p)) { parts.push(ts.isAwaitExpression(p) ? 'await' : 'yield'); at = p; continue; }
        if (ts.isTypeOfExpression(p) || ts.isVoidExpression(p) || ts.isDeleteExpression(p) || ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) { parts.push(`operand of ${ts.SyntaxKind[p.kind]}`); break; }
        if (ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isBindingElement(p)) { parts.push(`initializer of ${flat(p.name)}`); break; }
        if (ts.isComputedPropertyName(p)) { parts.push('computed key'); break; }
        if (ts.isForOfStatement(p) || ts.isForInStatement(p)) { parts.push(p.expression === at ? `iterated by ${ts.isForOfStatement(p) ? 'for-of' : 'for-in'}` : 'loop target'); break; }
        if (ts.isHeritageClause(p) || ts.isExpressionWithTypeArguments(p)) { parts.push('extends'); break; }
        parts.push(ts.SyntaxKind[p.kind]); break;
    }
    return parts.join(' / ');
}

/**
 * The observation sites of one text. `tainted` says whether a function value's
 * source text or name differs from its counterpart's (rule 1).
 *
 * Rule 2: a tainted value, an alias of one or an instance constructed from one
 * is allowed without a pin only as a direct or optional callee, as the
 * constructor of `new` when every constructor it may hold is reflection-free
 * (the instance is then tracked, because its prototype chain reaches the
 * constructor), in `===`/`!==` against an identifier or literal, as the target
 * of `=`, or as the initializer of a plain identifier binding (tracked; an
 * assignment's own value is tracked too and may be discarded by an expression
 * statement). Every other context is a site, including any property read
 * (.call/.apply too), argument, container entry, method, return and throw.
 *
 * Rule 3: inside a tainted function or class, or a method of an object or class
 * holding a tainted entry, the implicit routes to a function value are sites:
 * this, arguments, new.target, ==/!=, reads of constructor/caller/callee/
 * arguments and the stack-trace hooks (as members, destructuring keys or string
 * literals that may name a key at run time). `function`-keyword functions expose
 * the caller and arguments of a running invocation, so their values are tracked
 * like tainted ones, and their uses outside the allowed contexts are sites too.
 * When anything differs the root is tainted, so in practice these sites cover
 * the whole text.
 *
 * Rule 4: once the texts differ, engine error and stack text may differ too, in
 * any try block or promise chain: a try block's dynamic extent includes every
 * function it calls, so no syntactic restriction is sound. Every .message or
 * .stack read is a site; caught errors, rejection-handler parameters and
 * constructed errors are tracked like tainted values and allowed only in
 * ===/!== against an identifier or literal, typeof, the left of instanceof,
 * throw, as an `=` target or plain alias; error events and Promise.allSettled
 * (which turn exceptions into ordinary values) are sites.
 */
function collectSites(file: ts.SourceFile, checker: ts.TypeChecker, tainted: (fn: ts.Node) => boolean): RawSite[] {
    const sites: RawSite[] = [];
    const site = (node: ts.Node, rule: Rule, category: string) => { sites.push({node, rule, category}); };
    const symbols = new Map<ts.Identifier, ts.Symbol | undefined>();
    const symbolOf = (id: ts.Identifier) => {
        if (!symbols.has(id)) symbols.set(id, ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id ? checker.getShorthandAssignmentValueSymbol(id.parent) : checker.getSymbolAtLocation(id));
        return symbols.get(id);
    };
    const root = rootFunction(file), nodes: ts.Node[] = [];
    (function visit(node: ts.Node) { nodes.push(node); ts.forEachChild(node, visit); })(root);
    const reference = (node: ts.Node): node is ts.Identifier => ts.isIdentifier(node) && !keyPosition(node) && !declarationName(node);
    const local = (id: ts.Identifier) => (symbolOf(id)?.declarations ?? []).some(d => d.getSourceFile() === file);

    // Rule 1-2: tainted function values, the bindings and expressions carrying them.
    const taintedFunctions = new Set(nodes.filter(node => isFunctionValue(node) && tainted(node)));
    if (!taintedFunctions.size) return sites;
    const holding = new Map<ts.Symbol, Set<ts.Node>>(), carried = new Map<ts.Node, Set<ts.Node>>();
    let grew = false;
    const merge = <K>(map: Map<K, Set<ts.Node>>, key: K | undefined, values: Iterable<ts.Node>) => {
        if (key === undefined) return;
        let set = map.get(key);
        if (!set) { map.set(key, set = new Set()); grew = true; }
        for (const value of values) if (!set.has(value)) { set.add(value); grew = true; }
    };
    const reflectionFree = (values: Set<ts.Node>) => values.size > 0 && [...values].every(value => !containsReflection(value));
    // A `function`-keyword function exposes the caller and arguments of its
    // running invocation (`f.caller`, `f[k]`, Reflect.get(f, k)), and the caller
    // can be a tainted function: its value is tracked the same way, even when
    // its own text is unchanged (rule 3 sites, not rule 2).
    const sloppy = nodes.filter(node => ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node));
    for (const fn of new Set([...taintedFunctions, ...sloppy])) {
        if ((ts.isFunctionDeclaration(fn) || ts.isFunctionExpression(fn) || ts.isClassDeclaration(fn) || ts.isClassExpression(fn)) && fn.name) merge(holding, symbolOf(fn.name), [fn]);
        if (ts.isFunctionExpression(fn) || ts.isArrowFunction(fn) || ts.isClassExpression(fn)) merge(carried, fn, [fn]);
    }
    do {
        grew = false;
        for (const node of nodes) if (reference(node)) { const symbol = symbolOf(node), values = symbol && holding.get(symbol); if (values) merge(carried, node, values); }
        for (const [node, values] of [...carried]) {
            const position = outer(node), parent = position.parent, alias = aliasInitializer(parent, position);
            if (alias) { merge(holding, symbolOf(alias), values); if (ts.isBinaryExpression(parent)) merge(carried, parent, values); }
            // An instance reaches its constructor through its prototype chain: it carries the constructor's values.
            else if (ts.isNewExpression(parent) && parent.expression === position && reflectionFree(values)) merge(carried, parent, values);
        }
    } while (grew);
    for (const [node, values] of carried) {
        // The root's own position is the harness wrapper, not connector code: the
        // executor hands the root to executeScript, whose serialized text is the
        // artifact under test and whose name the dispatch tests pin separately.
        // References to the root from inside its text are classified as usual.
        if (node === root) continue;
        const position = outer(node), parent = position.parent;
        if (ts.isCallExpression(parent) && parent.expression === position) continue;
        if (ts.isNewExpression(parent) && parent.expression === position && reflectionFree(values)) continue;
        if (strictComparison(parent, position) || aliasInitializer(parent, position)) continue;
        if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.left === position) continue;
        if (ts.isExpressionStatement(parent) && (ts.isNewExpression(node) || ts.isBinaryExpression(node))) continue;
        const category = ts.isIdentifier(node) ? 'binding' : ts.isNewExpression(node) ? 'instance' : ts.isBinaryExpression(node) ? 'assignment' : 'function';
        if ([...values].some(value => taintedFunctions.has(value))) site(node, 'reference', category);
        else site(node, 'reflection', 'sloppy ' + category);
    }
    for (const fn of taintedFunctions) if (ts.isMethodDeclaration(fn) || ts.isGetAccessorDeclaration(fn) || ts.isSetAccessorDeclaration(fn)) site(fn, 'reference', 'method');

    // Rule 3: reflection-free bodies.
    const holders = new Set<ts.Node>([...taintedFunctions].filter(fn => ts.isClassLike(fn)));
    for (const {node} of sites) {
        const parent = outer(node).parent;
        if ((ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent) || ts.isSpreadAssignment(parent)) && ts.isObjectLiteralExpression(parent.parent)) holders.add(parent.parent);
        if (ts.isPropertyDeclaration(parent) && ts.isClassLike(parent.parent)) holders.add(parent.parent);
        if ((ts.isObjectLiteralExpression(node.parent) || ts.isClassLike(node.parent)) && isFunctionValue(node)) holders.add(node.parent);
    }
    const regions = new Set<ts.Node>(taintedFunctions);
    for (const holder of holders) for (const member of ts.isObjectLiteralExpression(holder) ? holder.properties : (holder as ts.ClassLikeDeclaration).members) {
        if (ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member) || ts.isConstructorDeclaration(member) || ts.isClassStaticBlockDeclaration(member)) regions.add(member);
        const value = (ts.isPropertyAssignment(member) || ts.isPropertyDeclaration(member)) && member.initializer ? unwrap(member.initializer) : undefined;
        if (value && (ts.isFunctionExpression(value) || ts.isArrowFunction(value))) regions.add(value);
    }
    const inRegion = (node: ts.Node) => { for (let p: ts.Node | undefined = node; p; p = p.parent) if (regions.has(p)) return true; return false; };
    for (const node of nodes) { const construct = reflectionConstruct(node); if (construct && inRegion(node)) site(node, 'reflection', construct); }

    // Rule 4: engine error and stack text.
    for (const node of nodes) {
        const key = staticKey(node) ?? destructuredKey(node), literalKey = keyLiteral(node);
        if (key !== undefined && errorKeys.has(key)) site(node, 'error-text', '.' + key);
        else if (literalKey !== undefined && errorKeys.has(literalKey)) site(node, 'error-text', `${JSON.stringify(literalKey)} literal`);
    }
    // Error bindings and the origin of the error they may hold (caught covers catch and rejection-handler parameters).
    const errors = new Map<ts.Symbol, 'caught' | 'constructed'>(), errorCarried = new Set<ts.Node>();
    const caughtParameter = (declaration: ts.ParameterDeclaration | ts.VariableDeclaration | undefined) => {
        if (!declaration) return;
        if (ts.isIdentifier(declaration.name)) { const symbol = symbolOf(declaration.name); if (symbol) errors.set(symbol, 'caught'); }
        else site(declaration, 'error-text', 'caught pattern');
    };
    for (const node of nodes) {
        if (ts.isCatchClause(node)) caughtParameter(node.variableDeclaration);
        const callee = ts.isCallExpression(node) || ts.isNewExpression(node) ? unwrap(node.expression) : undefined;
        const calleeName = callee && (ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : undefined);
        if (ts.isCallExpression(node) && callee && ts.isPropertyAccessExpression(callee)) {
            const handler = calleeName === 'catch' ? node.arguments[0] : calleeName === 'then' ? node.arguments[1] : undefined;
            if (handler) {
                const fn = unwrap(handler);
                if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) caughtParameter(fn.parameters[0]);
                else site(handler, 'error-text', 'rejection handler');
            }
        }
        // A listener for error events (global or member addEventListener) receives exceptions as ordinary values.
        if (ts.isCallExpression(node) && calleeName === 'addEventListener') {
            const event = node.arguments[0] && unwrap(node.arguments[0]);
            if (!event || !ts.isStringLiteralLike(event) || errorEvents.has(event.text)) site(node, 'error-text', 'error event');
        }
        if (ts.isIdentifier(node) && (errorEventHandlers.has(node.text) || node.text === 'allSettled')) site(node, 'error-text', node.text === 'allSettled' ? 'allSettled' : 'error event');
        // Constructed errors carry stack text naming the functions on the stack: Error(…), new Error(…),
        // new window.TypeError(…), Reflect.construct(Error, …), for any global error constructor.
        const constructor = calleeName === 'construct' && callee && ts.isPropertyAccessExpression(callee) && ts.isCallExpression(node) && node.arguments[0] ? unwrap(node.arguments[0]) : callee;
        const constructorName = constructor && (ts.isPropertyAccessExpression(constructor) ? constructor.name.text : ts.isIdentifier(constructor) ? constructor.text : undefined);
        if (constructor && constructorName && errorConstructors.has(constructorName) && !(ts.isIdentifier(constructor) && local(constructor))) errorCarried.add(node);
    }
    do {
        grew = false;
        const add = (node: ts.Node) => { if (!errorCarried.has(node)) { errorCarried.add(node); grew = true; } };
        for (const node of nodes) if (reference(node)) { const symbol = symbolOf(node); if (symbol && errors.has(symbol)) add(node); }
        const origin = (node: ts.Node): 'caught' | 'constructed' => ts.isIdentifier(node) ? errors.get(symbolOf(node)!) ?? 'caught' : ts.isBinaryExpression(node) ? origin(unwrap(node.right)) : 'constructed';
        for (const node of [...errorCarried]) {
            const position = outer(node), parent = position.parent, alias = aliasInitializer(parent, position);
            if (alias) { const symbol = symbolOf(alias); if (symbol && !errors.has(symbol)) { errors.set(symbol, origin(node)); grew = true; } if (ts.isBinaryExpression(parent)) add(parent); }
        }
    } while (grew);
    for (const node of errorCarried) {
        const position = outer(node), parent = position.parent;
        if (strictComparison(parent, position) || aliasInitializer(parent, position) || ts.isTypeOfExpression(parent) || ts.isThrowStatement(parent)) continue;
        if (ts.isBinaryExpression(parent) && parent.left === position && [ts.SyntaxKind.InstanceOfKeyword, ts.SyntaxKind.EqualsToken].includes(parent.operatorToken.kind)) continue;
        if (ts.isExpressionStatement(parent) && ts.isBinaryExpression(node)) continue;
        // Reported once, as the .message/.stack read itself.
        if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === position && errorKeys.has(staticKey(parent) ?? '')) continue;
        site(node, 'error-text', ts.isIdentifier(node) ? (errors.get(symbolOf(node)!) === 'constructed' ? 'constructed alias' : 'caught') : ts.isBinaryExpression(node) ? 'assignment' : 'constructed');
    }
    return sites;
}

/** Sites of both texts, structurally identical, described on the reference. */
function observationInventory(a: ts.SourceFile, b: ts.SourceFile, counterpart: ReadonlyMap<ts.Node, ts.Node>, checker: ts.TypeChecker): ObservationSite[] | string {
    const tainted = (fn: ts.Node) => { const other = counterpart.get(fn); return !other || fn.getText() !== other.getText() || functionName(fn) !== functionName(other); };
    const [sa, sb] = [collectSites(a, checker, tainted), collectSites(b, checker, tainted)];
    const identity = (s: RawSite, node: ts.Node | undefined) => node && `${s.rule}\0${s.category}\0${node.pos}\0${node.end}\0${node.kind}`;
    const ka = sa.map(s => identity(s, s.node)).sort(), kb = sb.map(s => identity(s, counterpart.get(s.node))).sort();
    if (ka.length !== kb.length || ka.some((k, i) => k !== kb[i])) return 'observation sites differ between the texts';
    // Labels: a function's name, else its kind and 1-based index among the functions directly inside its parent function.
    const root = rootFunction(a), children = new Map<ts.Node | undefined, ts.Node[]>();
    (function visit(node: ts.Node) { if (isFunctionValue(node)) { const parent = node === root ? undefined : enclosingFunction(node); children.set(parent, [...children.get(parent) ?? [], node]); } ts.forEachChild(node, visit); })(root);
    const label = (fn: ts.Node) => functionName(fn) || `${kindOf(fn)}#${(children.get(fn === root ? undefined : enclosingFunction(fn)) ?? []).indexOf(fn) + 1}`;
    const chainOf = (node: ts.Node) => { const names: string[] = []; for (let fn = enclosingFunction(node); fn; fn = fn === root ? undefined : enclosingFunction(fn)) names.unshift(label(fn)); return names.join(' > '); };
    const subjectOf = ({node, category}: RawSite): string => {
        if (category.startsWith('sloppy ')) return `${subjectOf({node, category: category.slice(7), rule: 'reference'})} (function keyword: exposes caller/arguments)`;
        switch (category) {
            case 'binding': return `binding ${(node as ts.Identifier).text}`;
            case 'function': case 'method': return functionName(node) ? `${kindOf(node)} ${label(node)}` : label(node);
            case 'instance': return `instance of new ${flat((node as ts.NewExpression).expression)}`;
            case 'assignment': return `value of assignment to ${flat((node as ts.BinaryExpression).left)}`;
            case 'caught': return `caught ${(node as ts.Identifier).text}`;
            case 'constructed alias': return `constructed-error alias ${(node as ts.Identifier).text}`;
            case 'constructed': return `constructed ${flat((node as ts.NewExpression | ts.CallExpression).expression)}`;
            default: return category;
        }
    };
    const contextFor = ({node, category}: RawSite): string => {
        if (category === '==' || category === '!=') return flat(node);
        if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return `on ${flat(node.expression)} / ${contextOf(node, label)}`;
        if (ts.isBindingElement(node) || ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) return `destructuring ${flat(node.parent)}`;
        return contextOf(node, label);
    };
    const order = (x: RawSite, y: RawSite) => x.node.getStart() - y.node.getStart() || x.node.end - y.node.end || x.rule.localeCompare(y.rule) || x.category.localeCompare(y.category);
    const counts = new Map<string, number>();
    return [...sa].sort(order).map(raw => {
        const described = {rule: raw.rule, chain: chainOf(raw.node), statement: statementText(raw.node), subject: subjectOf(raw), context: contextFor(raw)};
        const key = JSON.stringify(described), occurrence = (counts.get(key) ?? 0) + 1;
        counts.set(key, occurrence);
        return {...described, occurrence};
    });
}
const siteKey = (s: ObservationSite) => JSON.stringify([s.rule, s.chain, s.statement, s.subject, s.context, s.occurrence]);
const briefSite = (s: ObservationSite) => `${s.rule} ${s.subject} in ${s.chain || '(root)'} at ${JSON.stringify(s.statement.replace(/\s+/g, ' ').slice(0, 100))} (${s.context}) #${s.occurrence}`;

const literalKinds = new Set([ts.SyntaxKind.StringLiteral, ts.SyntaxKind.NumericLiteral, ts.SyntaxKind.BigIntLiteral, ts.SyntaxKind.RegularExpressionLiteral,
    ts.SyntaxKind.NoSubstitutionTemplateLiteral, ts.SyntaxKind.TemplateHead, ts.SyntaxKind.TemplateMiddle, ts.SyntaxKind.TemplateTail]);

/** `fresh: true` additionally requires every rename x->y to be capture-free on
 * its own: y absent from the reference and x absent from the candidate.
 * `pins`: the exact inventory of accepted observation sites. Strict default:
 * none, so any site refuses; a pin that matches no single site refuses too. */
export function compareFunctionText(reference: string, candidate: string, {fresh = false, pins = []}: {fresh?: boolean; pins?: readonly ObservationSite[]} = {}): Equivalence {
    const analysis = analyze(reference, candidate), renames = [...analysis.renames], unfresh = [...analysis.unfresh ?? []], sites = (analysis.sites ?? []).map(s => ({...s}));
    if (!analysis.ok) return {ok: false, reason: analysis.reason, renames, unfresh, sites};
    const found = new Set(sites.map(siteKey)), pinned = new Map<string, number>();
    for (const pin of pins) pinned.set(siteKey(pin), (pinned.get(siteKey(pin)) ?? 0) + 1);
    const unpinned = sites.filter(s => !pinned.has(siteKey(s))), stale = pins.filter(p => !found.has(siteKey(p)) || pinned.get(siteKey(p))! > 1);
    if (unpinned.length) return {ok: false, reason: `observability: ${unpinned.length} unpinned observation site(s), first: ${briefSite(unpinned[0]!)}`, renames, unfresh, sites};
    if (stale.length) return {ok: false, reason: `observability: ${stale.length} pin(s) match no single site, first: ${briefSite(stale[0]!)}`, renames, unfresh, sites};
    if (fresh && unfresh.length) return {ok: false, reason: 'rename target not fresh: ' + unfresh.join(', '), renames, unfresh, sites};
    return {ok: true, renames, unfresh, sites};
}

/** The pin-independent analysis is deterministic in the two texts: compute it once per pair. */
type Analysis = {ok: boolean; reason?: string; renames: string[]; unfresh?: string[]; sites?: ObservationSite[]};
const analyses = new Map<string, Analysis>();
function analyze(reference: string, candidate: string) {
    const memo = JSON.stringify([reference, candidate]);
    if (!analyses.has(memo)) analyses.set(memo, analyzeTexts(reference, candidate));
    return analyses.get(memo)!;
}
function analyzeTexts(reference: string, candidate: string): Analysis {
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
    /** Structural pairing of reference and candidate nodes (both directions), for the observability inventory. */
    const counterpart = new Map<ts.Node, ts.Node>();
    const pair = (x: ts.Node, y: ts.Node) => { counterpart.set(x, y); counterpart.set(y, x); };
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
        pair(x, y);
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
        pair(x, y);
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
    let ok = walk(a.statements[0]!, b.statements[0]!), sites: ObservationSite[] = [];
    if (ok) {
        const inventory = observationInventory(a, b, counterpart, checker);
        if (typeof inventory === 'string') { ok = false; reason = 'observability: ' + inventory; }
        else sites = inventory;
    }
    const names = (file: ts.SourceFile) => { const found = new Set<string>(); const visit = (n: ts.Node): void => { if (ts.isIdentifier(n) && !keyPosition(n)) found.add(n.text); ts.forEachChild(n, visit); }; visit(file); return found; };
    const [inReference, inCandidate] = [names(a), names(b)];
    const unfresh = [...nameForward].filter(([x, y]) => x !== y && (inReference.has(y) || inCandidate.has(x))).map(([x, y]) => `${x}->${y}`).sort();
    return {ok, ...(ok ? {} : {reason}), renames: [...renames].sort(), unfresh, sites};
}
