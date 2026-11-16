#!/usr/bin/env node
// Appends one diagnostic event to <main checkout>/.dev/tasks/<task-id>/events.jsonl.
// The main checkout is found through Git's common directory, so every linked
// worktree writes to the same log and the log outlives worktree cleanup.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {parseArgs} from 'node:util';
import {fileURLToPath, pathToFileURL} from 'node:url';

// Task IDs name a folder, so they are limited to one safe path segment.
const TOKEN = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
const TOKEN_LIMIT = 64;
const SUMMARY_LIMIT = 2000;
const VALUE_LIMIT = 500;
const EVIDENCE_LIMIT = 20;
const DEFAULT_ACTOR = 'orchestrator';

const OPTIONS = {
  summary: {type: 'string'},
  actor: {type: 'string'},
  session: {type: 'string'},
  node: {type: 'string'},
  model: {type: 'string'},
  effort: {type: 'string'},
  evidence: {type: 'string', multiple: true},
  help: {type: 'boolean', short: 'h'},
};

const HELP = `Usage: npm run task:log -- <task-id> <event> --summary '<text>' [options]
       node scripts/task-log.mjs <task-id> <event> --summary '<text>' [options]

Appends one event, as one JSON line, to the task's diagnostic log:
  <main checkout>/.dev/tasks/<task-id>/events.jsonl

The main checkout is resolved through Git's common directory, so the command
writes to the same file from any linked worktree and the log survives worktree
cleanup. The log is local, ignored by Git, and readable only by its owner
(folders 0700, file 0600). The command contacts no service.

Arguments:
  <task-id>        Task folder name: lowercase letters and digits, optionally
                   joined by single ".", "_" or "-"; at most ${TOKEN_LIMIT} characters.
  <event>          Event kind in the same form, for example assignment, handoff,
                   decision, review, blocker or completion.

Options:
  --summary TEXT   Required. Short factual description, at most ${SUMMARY_LIMIT} characters.
  --actor ROLE     Role recording the event (default: ${DEFAULT_ACTOR}).
  --session ID     Session the event concerns.
  --node NODE      Plan node the event concerns.
  --model NAME     Model that was observed; leave out when not observed.
  --effort LEVEL   Effort that was observed; leave out when not observed.
  --evidence REF   Commit, path, URL or other reference. May be repeated, up to
                   ${EVIDENCE_LIMIT} times.
  -h, --help       Show this help.

Optional values are at most ${VALUE_LIMIT} characters each. Each line records timestamp
(UTC), task_id, actor, event and summary, plus node, session, model, effort and
evidence (a list) when given.

Values are stored exactly as given; nothing is redacted. Do not log secrets,
credentials, raw prompts or private user data. The orchestrator is the intended
writer of a task's log; other roles report their context to it.

Exit status: 0 appended; 1 could not resolve the main checkout or write the
log; 2 usage error.`;

class UsageError extends Error {}

function requireToken(label, value) {
  if (value === undefined) throw new UsageError(`missing <${label}>`);
  if (value.length > TOKEN_LIMIT || !TOKEN.test(value)) {
    throw new UsageError(`<${label}> must be lowercase letters and digits, optionally joined by single ".", "_" or "-", at most ${TOKEN_LIMIT} characters; got ${JSON.stringify(value)}`);
  }
  return value;
}

function requireText(option, value, limit) {
  if (value.trim() === '') throw new UsageError(`--${option} must not be empty`);
  if (value.length > limit) throw new UsageError(`--${option} is ${value.length} characters; the limit is ${limit}`);
  return value;
}

function buildRecord(argv) {
  let parsed;
  try {
    parsed = parseArgs({args: argv, options: OPTIONS, allowPositionals: true, tokens: true});
  } catch (error) {
    throw new UsageError(error.message);
  }
  const {values, positionals, tokens} = parsed;
  if (values.help) return null;
  const given = tokens.filter((token) => token.kind === 'option').map((token) => token.name);
  const repeated = given.find((name, index) => !OPTIONS[name].multiple && given.indexOf(name) !== index);
  if (repeated) throw new UsageError(`--${repeated} was given more than once`);
  if (positionals.length > 2) throw new UsageError(`expected <task-id> and <event>, got ${positionals.length} arguments; quote the --summary text`);
  const taskId = requireToken('task-id', positionals[0]);
  const event = requireToken('event', positionals[1]);
  if (values.summary === undefined) throw new UsageError('--summary is required');
  const evidence = values.evidence ?? [];
  if (evidence.length > EVIDENCE_LIMIT) throw new UsageError(`--evidence was given ${evidence.length} times; the limit is ${EVIDENCE_LIMIT}`);

  const record = {
    timestamp: new Date().toISOString(),
    task_id: taskId,
    actor: requireText('actor', values.actor ?? DEFAULT_ACTOR, VALUE_LIMIT),
    event,
  };
  for (const option of ['node', 'session', 'model', 'effort']) {
    if (values[option] !== undefined) record[option] = requireText(option, values[option], VALUE_LIMIT);
  }
  record.summary = requireText('summary', values.summary, SUMMARY_LIMIT);
  if (evidence.length) record.evidence = evidence.map((reference) => requireText('evidence', reference, VALUE_LIMIT));
  return record;
}

export function resolveMainCheckout() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  let commonDirectory;
  try {
    commonDirectory = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      {cwd: here, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trimEnd();
  } catch (error) {
    throw new Error(`could not resolve the main checkout with Git: ${String(error.stderr || error.message).trim()}`);
  }
  if (path.basename(commonDirectory) !== '.git') {
    throw new Error(`could not resolve the main checkout: Git common directory ${commonDirectory} is not a checkout's .git folder`);
  }
  return path.dirname(commonDirectory);
}

export function appendEvent(mainCheckout, record) {
  const tasks = path.join(mainCheckout, '.dev', 'tasks');
  const folder = path.join(tasks, record.task_id);
  fs.mkdirSync(folder, {recursive: true, mode: 0o700});
  // A symlinked folder would move the log outside the main checkout's .dev/tasks.
  if (fs.realpathSync(folder) !== path.join(fs.realpathSync(mainCheckout), '.dev', 'tasks', record.task_id)) {
    throw new Error(`${folder} resolves outside the main checkout's .dev/tasks; nothing was written`);
  }
  fs.chmodSync(tasks, 0o700);
  fs.chmodSync(folder, 0o700);
  const file = path.join(folder, 'events.jsonl');
  const {O_WRONLY, O_APPEND, O_CREAT, O_NOFOLLOW} = fs.constants;
  const descriptor = fs.openSync(file, O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW, 0o600);
  try {
    fs.fchmodSync(descriptor, 0o600);
    fs.writeSync(descriptor, `${JSON.stringify(record)}\n`);
  } finally {
    fs.closeSync(descriptor);
  }
  return file;
}

export function main(argv) {
  try {
    const record = buildRecord(argv);
    if (record === null) {
      console.log(HELP);
      return 0;
    }
    const file = appendEvent(resolveMainCheckout(), record);
    console.log(`Appended to ${file}\n${JSON.stringify(record)}`);
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`task:log: ${error.message}\nUsage: npm run task:log -- <task-id> <event> --summary '<text>' [options]. Use --help for details.`);
      return 2;
    }
    console.error(`task:log: ${error.message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
