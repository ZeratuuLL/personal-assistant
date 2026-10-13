import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../src/', import.meta.url));
// Inspect emitted runtime imports, so type-only contracts do not create false edges.
const edges = new Map<string, string[]>();
function dependencies(file: string): string[] {
  const cached = edges.get(file);
  if (cached) return cached;
  const emitted = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
    fileName: file,
  }).outputText;
  const source = ts.createSourceFile(file, emitted, ts.ScriptTarget.ESNext, true);
  const imports: string[] = [];
  function visit(node: ts.Node): void {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const name = node.moduleSpecifier.text;
      if (name.startsWith('.')) imports.push(path.resolve(path.dirname(file), name.replace(/\.js$/, '.ts')));
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
      const name = node.arguments[0].text;
      if (name.startsWith('.')) imports.push(path.resolve(path.dirname(file), name.replace(/\.js$/, '.ts')));
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  edges.set(file, imports);
  return imports;
}
function closure(entry: string): Set<string> {
  const seen = new Set<string>();
  const pending = [...dependencies(entry)];
  while (pending.length) {
    const file = pending.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    pending.push(...dependencies(file));
  }
  return seen;
}
test('common query, offer and result validation has only pure common runtime dependencies', () => {
  for (const entry of ['request.ts', 'offers.ts', 'result.ts']) {
    const actual = [...closure(path.join(root, entry))].map(file => path.relative(root, file));
    assert.deepEqual(actual.filter(file => !['request.ts','offers.ts','result.ts','sources.ts','errors.ts','distance-core.ts'].includes(file)), [], entry);
  }
});
test('provider registry and search orchestration are not in runtime dependency cycles', () => {
  for (const entry of ['providers/index.ts', 'search.ts', 'providers/connector-run.ts', 'providers/ihg/adapter.ts', 'providers/ihg/account.ts', 'providers/hilton/adapter.ts', 'providers/hilton/account.ts', 'providers/marriott/search.ts', 'providers/marriott/account.ts']) {
    const file = path.join(root, entry);
    assert.equal(closure(file).has(file), false, entry);
  }
});

test('shared persisted hotel state has no harness or credential-worker runtime dependency', () => {
 const stateRoot=path.resolve(root,'../../hotel-state/src');
 for(const entry of ['ihg.ts','hilton.ts','marriott.ts']){
  const actual=[...closure(path.join(stateRoot,entry))];
  assert.deepEqual(actual.filter(file=>file.includes('/hotel-harness/')||file.includes('/credential-worker/')),[],entry);
 }
});
