import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import {transformSync} from 'esbuild';

/** Reuse actual provider fixture declarations, without importing/registering their
 * test callbacks. Explicit names/dependencies keep this an offline test utility;
 * none of this supplied-code machinery belongs in the shipped connector. */
export function fixtureDeclarations(file: URL, names: readonly string[], globals: Record<string, unknown> = {}): Record<string, any> {
    const source = readFileSync(file, 'utf8');
    const ast = ts.createSourceFile(file.pathname, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const selected: string[] = [], found = new Set<string>();
    for (const statement of ast.statements) {
        if (ts.isVariableStatement(statement)) for (const declaration of statement.declarationList.declarations) {
            if (ts.isIdentifier(declaration.name) && names.includes(declaration.name.text)) {
                found.add(declaration.name.text); selected.push('const ' + declaration.getText(ast) + ';');
            }
        }
        if (ts.isFunctionDeclaration(statement) && statement.name && names.includes(statement.name.text)) {
            found.add(statement.name.text); selected.push(statement.getText(ast));
        }
    }
    if (names.some(name => !found.has(name))) throw Error('Missing compatibility fixture declaration in ' + file.pathname);
    const code = transformSync(selected.join('\n'), {loader: 'ts', target: 'es2022'}).code;
    return runInNewContext(code + '\n;({' + names.join(',') + '})', {URL, URLSearchParams, ...globals});
}
