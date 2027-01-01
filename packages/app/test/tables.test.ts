import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";

// The page's two scripts, loaded as the page loads them. Without a document only the pure part runs.
for (const name of ["commonmark.min.js", "app.js"]) {
  runInThisContext(readFileSync(new URL(`../web/${name}`, import.meta.url), "utf8"), name);
}
const { addTables, commonmark } = globalThis as any;
const parser = addTables(new commonmark.Parser());

// A block as text: a table as its rows of cells, anything else as `type: text`, with its containers in front.
function blocks(source: string): unknown[] {
  const text = (node: any): string => {
    let out = node.literal ?? (node.type === "softbreak" ? "\n" : "");
    for (let child = node.firstChild; child; child = child.next) out += text(child);
    return { strong: `**${out}**`, code: `\`${out}\``, link: `[${out}](${node.destination})` }[node.type as string] ?? out;
  };
  const children = (node: any): any[] => {
    const out = [];
    for (let child = node.firstChild; child; child = child.next) out.push(child);
    return out;
  };
  const read = (node: any, path: string): unknown[] => children(node).flatMap((child) => {
    if (child.type === "custom_block") {
      const rows = children(child).map((row) => children(row).map(text));
      return [path ? { [path.trim()]: rows } : rows];
    }
    if (["list", "item", "block_quote"].includes(child.type)) return read(child, `${path}${child.type} `);
    return [`${path}${child.type}: ${text(child).trimEnd()}`];
  });
  return read(parser.parse(source), "");
}

const AB = "| a | b |\n|---|---|\n";

// What is expected here is what Apple's AttributedString(markdown:) gives for the same text, which the iPhone app uses.
const cases: Record<string, [string, unknown[]]> = {
  "a plain table": [`${AB}| 1 | 2 |\n`, [[["a", "b"], ["1", "2"]]]],
  "no outer pipes": ["a | b\n--- | ---\n1 | 2", [[["a", "b"], ["1", "2"]]]],
  "only a head": [AB, [[["a", "b"]]]],
  "bold, code and a link": ["| **a** | `b` |\n|---|---|\n| [x](https://example.com) | 1 |",
    [[["**a**", "`b`"], ["[x](https://example.com)", "1"]]]],
  "empty cells": [`${AB}|  | 2 |\n| 1 | |`, [[["a", "b"], ["", "2"], ["1", ""]]]],
  "escaped pipes, also in code": [`${AB}| 1 \\| 2 | \`x \\| y\` |`, [[["a", "b"], ["1 | 2", "`x | y`"]]]],
  "a pipe in code ends the cell": [`${AB}| \`x | y\` | z |`, [[["a", "b"], ["`x", "y`"]]]],
  "a short and a long row": [`${AB}| 1 |\n| 1 | 2 | 3 |`, [[["a", "b"], ["1", ""], ["1", "2"]]]],
  "a head with more or fewer cells than the dashes": ["| a | b |\n|---|\n\n| a | b |\n|---|---|---|",
    ["paragraph: | a | b |\n|---|", "paragraph: | a | b |\n|---|---|---|"]],
  "straight after a line of text": [`One\nTwo\n${AB}| 1 | 2 |`, ["paragraph: One\nTwo", [["a", "b"], ["1", "2"]]]],
  "text without a blank line after is a row": [`${AB}| 1 | 2 |\nText`, [[["a", "b"], ["1", "2"], ["Text", ""]]]],
  "text after a blank line": [`${AB}\nText`, [[["a", "b"]], "paragraph: Text"]],
  "another block ends it": [`${AB}# H\n\n${AB}2. x\n\n${AB}---`,
    [[["a", "b"]], "heading: H", [["a", "b"]], "list item paragraph: x", [["a", "b"]], "thematic_break: "]],
  "in a list": ["1. one\n   | a | b |\n   |---|---|\n   | 1 | 2 |\n2. two",
    ["list item paragraph: one", { "list item": [["a", "b"], ["1", "2"]] }, "list item paragraph: two"]],
  "in a quote, which a line without its mark ends": ["> | a | b |\n> |---|---|\n> | 1 | 2 |\n| 3 | 4 |",
    [{ block_quote: [["a", "b"], ["1", "2"]] }, "paragraph: | 3 | 4 |"]],
  "in code": [`\`\`\`\n${AB}\`\`\``, [`code_block: ${AB.trimEnd()}`]],
  "pipes without dashes": ["a | b and c | d\n| 1 | 2 |", ["paragraph: a | b and c | d\n| 1 | 2 |"]],
  "dashes that underline a heading or begin a list": ["| a |\n---\n\na | b\n- | -",
    ["heading: | a |", "paragraph: a | b", "list item paragraph: | -"]],
  "a link definition is a cell like any other": [`${AB}| [x]: y | 2 |`, [[["a", "b"], ["[x]: y", "2"]]]],
  "HTML stays text": [`${AB}| <b>x</b> | 1<br>2 |`, [[["a", "b"], ["<b>x</b>", "1<br>2"]]]],
};

for (const [name, [source, expected]] of Object.entries(cases)) {
  test(`table: ${name}`, () => assert.deepEqual(blocks(source), expected));
}

test("a table's columns are aligned as its dashes say", () => {
  const table = parser.parse("| a | b | c | d |\n|:--|:-:|--:|---|").firstChild;
  assert.deepEqual([...table.align], ["", "center", "right", ""]);
});

test("a list with a table right below an item's text stays tight", () => {
  const list = parser.parse("- one\n  | a |\n  |---|\n  | 1 |\n- two").firstChild;
  assert.equal(list.listTight, true);
});

test("a table that is still arriving never loses a row it showed", () => {
  const source = "| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |";
  let rows = 0;
  for (let end = AB.length - 1; end <= source.length; end++) {
    const [table, ...rest] = blocks(source.slice(0, end)) as unknown[][];
    assert.equal(rest.length, 0);
    assert.ok(table!.length >= rows);
    rows = table!.length;
  }
  assert.equal(rows, 3);
});
