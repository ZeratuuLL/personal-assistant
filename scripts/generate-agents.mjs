#!/usr/bin/env node
// Renders the shared agent sources in agents/<name>.md into the native
// definitions each client loads: .claude/agents/<name>.md and
// .codex/agents/<name>.toml. Sources are discovered from the folder; there is
// no role list. `check` compares the same rendering in memory and writes nothing.
import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {parse as parseToml, stringify as stringifyToml} from 'smol-toml';
import {Document, parseDocument} from 'yaml';

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_DIR = 'agents';
const OUTPUT_DIRS = ['.claude/agents', '.codex/agents'];
const TOP_LEVEL = ['name', 'description', 'claude', 'codex'];
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const NAME_LIMIT = 64;
// Named effort levels the installed clients accept (read from Claude Code 2.1
// and Codex 0.153); recheck after client upgrades. Anything else is rejected
// here rather than written into a file the client would refuse or ignore.
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const CODEX_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

const nonEmptyString = (value) => (typeof value === 'string' && value.trim() !== '' ? null : 'must be a nonempty string');
const oneOf = (allowed) => (value) => (allowed.includes(value) ? null : `must be one of: ${allowed.join(', ')}`);
// Per-client settings a source may carry, in the order they are written out.
const CLIENT_SETTINGS = {
  claude: {model: nonEmptyString, effort: oneOf(CLAUDE_EFFORTS)},
  codex: {model: nonEmptyString, model_reasoning_effort: oneOf(CODEX_EFFORTS)},
};

const HELP = `Usage: npm run agents:generate
       npm run agents:check
       node scripts/generate-agents.mjs <generate|check>

Renders every ${SOURCE_DIR}/<name>.md source into the native agent definitions:
  .claude/agents/<name>.md    YAML frontmatter followed by the persona
  .codex/agents/<name>.toml   the persona as developer_instructions

Source format. The first line is "---", YAML frontmatter follows, and the next
"---" line closes it. Everything after that line is the persona and is embedded
unchanged, whitespace included, in both native files.

  ---
  name: <the file name without .md>
  description: <nonempty text>
  claude:
    model: <nonempty text>
    effort: <${CLAUDE_EFFORTS.join(' | ')}>
  codex:
    model: <nonempty text>
    model_reasoning_effort: <${CODEX_EFFORTS.join(' | ')}>
  ---
  <persona>

name and description are required and shared by both clients. claude, codex
and each setting inside them are optional; a setting left out is left out of
the native file, so the client applies its own default. Names are lowercase
letters and digits joined by single hyphens, at most ${NAME_LIMIT} characters.

Any other field, a wrong type or value, an empty persona, or anything in
${SOURCE_DIR}/ that is not a <name>.md source is an error. Nothing is written or
compared until every source is valid.

Commands:
  generate  Create missing native files and update stale ones; files already
            up to date are not rewritten. Files in ${OUTPUT_DIRS.join('/ or ')}/
            that no source produces are reported and never deleted.
  check     Read-only. Report missing, stale and extra native files by path.

Exit status:
  0  generate wrote what was needed and no extra files remain; check found the
     native files in sync (also when there are no sources and no native files)
  1  invalid sources, differences found by check, or extra files
  2  usage error`;

const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});

// Splits "---\n<yaml>---\n<body>". `frontmatter` keeps the opening line, which
// YAML reads as a document marker, so YAML error positions are file positions.
// `body` is everything after the closing delimiter line, untouched.
function splitFrontmatter(text) {
  if (!/^---\r?\n/.test(text)) return {error: 'must begin with a "---" line that opens the YAML frontmatter'};
  let lineStart = text.indexOf('\n') + 1;
  for (;;) {
    const lineEnd = text.indexOf('\n', lineStart);
    const line = lineEnd === -1 ? text.slice(lineStart) : text.slice(lineStart, lineEnd);
    if (line === '---' || line === '---\r') {
      return {frontmatter: text.slice(0, lineStart), body: lineEnd === -1 ? '' : text.slice(lineEnd + 1)};
    }
    if (lineEnd === -1) return {error: 'has no "---" line closing the YAML frontmatter'};
    lineStart = lineEnd + 1;
  }
}

function readSource(root, fileName) {
  const source = `${SOURCE_DIR}/${fileName}`;
  const fail = (messages) => ({errors: messages.map((message) => `${source}: ${message}`)});
  const bytes = fs.readFileSync(path.join(root, source));
  let text;
  try {
    text = decoder.decode(bytes);
  } catch {
    return fail(['is not valid UTF-8']);
  }
  const split = splitFrontmatter(text);
  if (split.error) return fail([split.error]);
  const document = parseDocument(split.frontmatter, {prettyErrors: true});
  // Warnings include unresolved tags, which YAML would otherwise read as plain text.
  const problems = [...document.errors, ...document.warnings];
  if (problems.length) return fail(problems.map((problem) => `invalid YAML frontmatter: ${problem.message.trimEnd()}`));
  const data = document.toJS();
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    return fail([`frontmatter must be a YAML mapping with ${TOP_LEVEL.join(', ')}`]);
  }

  const errors = [];
  for (const key of Object.keys(data)) {
    if (!TOP_LEVEL.includes(key)) errors.push(`unknown field "${key}" (supported: ${TOP_LEVEL.join(', ')})`);
  }
  const stem = fileName.slice(0, -'.md'.length);
  if (!Object.hasOwn(data, 'name')) errors.push('missing required field "name"');
  else if (typeof data.name !== 'string' || !NAME.test(data.name) || data.name.length > NAME_LIMIT) {
    errors.push(`name must be lowercase letters and digits joined by single hyphens, at most ${NAME_LIMIT} characters`);
  } else if (data.name !== stem) {
    errors.push(`name "${data.name}" must equal the file name without .md ("${stem}")`);
  }
  if (!Object.hasOwn(data, 'description')) errors.push('missing required field "description"');
  else if (nonEmptyString(data.description)) errors.push(`description ${nonEmptyString(data.description)}`);

  const settings = {};
  for (const [client, fields] of Object.entries(CLIENT_SETTINGS)) {
    settings[client] = {};
    if (!Object.hasOwn(data, client)) continue;
    const supported = Object.keys(fields).join(', ');
    const given = data[client];
    if (given === null || typeof given !== 'object' || Array.isArray(given)) {
      errors.push(`${client} must be a mapping of settings (supported: ${supported})`);
      continue;
    }
    for (const key of Object.keys(given)) {
      if (!Object.hasOwn(fields, key)) errors.push(`unknown field "${client}.${key}" (supported: ${supported})`);
    }
    for (const [key, problemWith] of Object.entries(fields)) {
      if (!Object.hasOwn(given, key)) continue;
      const problem = problemWith(given[key]);
      if (problem) errors.push(`${client}.${key} ${problem}`);
      else settings[client][key] = given[key];
    }
  }
  if (split.body.trim() === '') errors.push('the persona after the frontmatter is empty');
  if (errors.length) return fail(errors);
  return {agent: {name: data.name, description: data.description, source, ...settings, body: split.body}};
}

// A name must equal its file name, so names are unique without a separate check.
function loadSources(root) {
  let entries = [];
  try {
    entries = fs.readdirSync(path.join(root, SOURCE_DIR), {withFileTypes: true});
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const agents = [];
  const errors = [];
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) {
      errors.push(`${SOURCE_DIR}/${entry.name}: unexpected entry; ${SOURCE_DIR}/ holds only <name>.md agent sources`);
      continue;
    }
    const result = readSource(root, entry.name);
    if (result.errors) errors.push(...result.errors);
    else agents.push(result.agent);
  }
  return {agents, errors};
}

// Provenance lives in comments of each native format, outside the persona text.
const provenance = (agent) => [
  `Generated from ${agent.source} by scripts/generate-agents.mjs.`,
  'Do not edit this file. Edit the source, then run: npm run agents:generate',
];

function unfaithful(agent, client) {
  return new Error(`${agent.source}: the rendered ${client} definition does not read back as the source; nothing was written`);
}

function renderClaude(agent) {
  const frontmatter = {name: agent.name, description: agent.description, ...agent.claude};
  const document = new Document(frontmatter);
  document.commentBefore = provenance(agent).map((line) => ` ${line}`).join('\n');
  // lineWidth 0 keeps every scalar on its own line instead of folding long text.
  const text = `---\n${document.toString({lineWidth: 0})}---\n${agent.body}`;
  const readBack = splitFrontmatter(text);
  if (readBack.body !== agent.body || !isDeepStrictEqual(parseDocument(readBack.frontmatter).toJS(), frontmatter)) {
    throw unfaithful(agent, 'Claude');
  }
  return text;
}

function renderCodex(agent) {
  const table = {name: agent.name, description: agent.description, ...agent.codex, developer_instructions: agent.body};
  const text = `${provenance(agent).map((line) => `# ${line}\n`).join('')}${stringifyToml(table)}`;
  // The parser returns a prototype-less table; spread it to compare contents.
  if (!isDeepStrictEqual({...parseToml(text)}, table)) throw unfaithful(agent, 'Codex');
  return text;
}

// Every file below the native directories, mapped to whether it is a regular file.
function listNativeFiles(root) {
  const files = new Map();
  const walk = (directory) => {
    let entries;
    try {
      entries = fs.readdirSync(path.join(root, directory), {withFileTypes: true});
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      const child = `${directory}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else files.set(child, entry.isFile());
    }
  };
  OUTPUT_DIRS.forEach(walk);
  return files;
}

function compare(root, expected) {
  const actual = listNativeFiles(root);
  const missing = [];
  const stale = [];
  for (const [file, content] of expected) {
    if (!actual.has(file)) missing.push(file);
    else if (!actual.get(file) || !Buffer.from(content).equals(fs.readFileSync(path.join(root, file)))) stale.push(file);
  }
  const extra = [...actual.keys()].filter((file) => !expected.has(file)).sort();
  return {missing, stale, extra};
}

function write(root, file, content) {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), {recursive: true});
  // O_NOFOLLOW: a symlink at an output path could point at a source. Fail
  // instead of writing through it.
  const {O_WRONLY, O_CREAT, O_TRUNC, O_NOFOLLOW} = fs.constants;
  fs.writeFileSync(target, content, {flag: O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW});
}

const count = (number, noun) => `${number} ${noun}${number === 1 ? '' : 's'}`;
const EXTRA_HINT = `Extra files are never deleted automatically: remove them, or add the matching ${SOURCE_DIR}/<name>.md source.`;

function run(mode, root) {
  const label = `agents:${mode}`;
  const {agents, errors} = loadSources(root);
  if (errors.length) {
    console.error(`${label}: invalid agent sources; nothing was ${mode === 'check' ? 'compared' : 'written'}.`);
    for (const error of errors) console.error(`  ${error.replaceAll('\n', '\n    ')}`);
    return 1;
  }
  const expected = new Map();
  for (const agent of agents) {
    expected.set(`.claude/agents/${agent.name}.md`, renderClaude(agent));
    expected.set(`.codex/agents/${agent.name}.toml`, renderCodex(agent));
  }
  const {missing, stale, extra} = compare(root, expected);
  const report = (kind, files) => files.forEach((file) => console.error(`  ${kind.padEnd(8)} ${file}`));
  const sources = count(agents.length, 'source');
  const noSources = agents.length === 0 ? ` No ${SOURCE_DIR}/*.md sources exist, so every native agent file is extra.` : '';

  if (mode === 'check') {
    if (missing.length + stale.length + extra.length === 0) {
      console.log(agents.length
        ? `${label}: ${sources} and ${count(expected.size, 'native file')} are in sync.`
        : `${label}: no ${SOURCE_DIR}/*.md sources and no native agent files; nothing to compare.`);
      return 0;
    }
    console.error(`${label}: native agent files do not match ${SOURCE_DIR}/*.md.${noSources}`);
    report('missing', missing);
    report('stale', stale);
    report('extra', extra);
    if (missing.length + stale.length) console.error('Run "npm run agents:generate" to write missing and stale files.');
    if (extra.length) console.error(EXTRA_HINT);
    return 1;
  }

  for (const file of [...missing, ...stale]) write(root, file, expected.get(file));
  missing.forEach((file) => console.log(`  created  ${file}`));
  stale.forEach((file) => console.log(`  updated  ${file}`));
  const unchanged = expected.size - missing.length - stale.length;
  console.log(agents.length
    ? `${label}: ${sources}, ${count(expected.size, 'native file')} (${missing.length} created, ${stale.length} updated, ${unchanged} unchanged).`
    : `${label}: no ${SOURCE_DIR}/*.md sources; nothing to generate.`);
  if (extra.length === 0) return 0;
  report('extra', extra);
  console.error(`${label}: ${count(extra.length, 'extra file')} remain${extra.length === 1 ? 's' : ''}.${noSources} ${EXTRA_HINT}`);
  return 1;
}

export function main(argv, root = repository) {
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) {
    console.log(HELP);
    return 0;
  }
  if (argv.length !== 1 || !['generate', 'check'].includes(argv[0])) {
    console.error('Expected exactly one command: generate or check. Use --help.');
    return 2;
  }
  return run(argv[0], root);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
