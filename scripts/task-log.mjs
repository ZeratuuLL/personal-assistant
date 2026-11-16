#!/usr/bin/env node
// Appends one row to <main checkout>/.dev/tasks/<task-id>/events.jsonl: either a
// free-form note, or a dispatch, bind or finish record of the execution index.
// The main checkout is found through Git's common directory, so every linked
// worktree writes to the same log and the log outlives worktree cleanup.
import fs from 'node:fs';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {
  analyzeIndex, isToken, loadNative, OUTCOMES, parseSessionRef, readIndex, resolveMainCheckout,
  SELECTOR_FORMS, selectorId, TOKEN_LIMIT, verifyExecution,
} from './task-trace-lib.mjs';

const SUMMARY_LIMIT = 2000;
const VALUE_LIMIT = 500;
const EVIDENCE_LIMIT = 20;
const DEFAULT_ACTOR = 'orchestrator';
const TOKEN_FORM = `lowercase letters and digits, optionally joined by single ".", "_" or "-", at most ${TOKEN_LIMIT} characters`;

const OPTIONS = {
  summary: {type: 'string'},
  actor: {type: 'string'},
  session: {type: 'string'},
  node: {type: 'string'},
  model: {type: 'string'},
  effort: {type: 'string'},
  evidence: {type: 'string', multiple: true},
  execution: {type: 'string'},
  from: {type: 'string'},
  to: {type: 'string'},
  role: {type: 'string'},
  after: {type: 'string', multiple: true},
  trace: {type: 'string'},
  start: {type: 'string'},
  end: {type: 'string'},
  outcome: {type: 'string'},
  'exit-code': {type: 'string'},
  'no-trace': {type: 'boolean'},
  help: {type: 'boolean', short: 'h'},
};
const NOTE_OPTIONS = ['summary', 'actor', 'session', 'node', 'model', 'effort', 'evidence'];
// The three events that register an execution; every other event is a note.
const INDEX_OPTIONS = {
  dispatch: ['execution', 'from', 'to', 'role', 'after', 'summary', 'actor'],
  bind: ['execution', 'session', 'trace', 'start', 'actor'],
  finish: ['execution', 'end', 'outcome', 'exit-code', 'no-trace', 'summary', 'actor'],
};

const HELP = `Usage: npm run task:log -- <task-id> <event> --summary '<text>' [options]
       npm run task:log -- <task-id> dispatch --execution X --from CLIENT:SESSION
           --to CLIENT:SESSION|CLIENT:new --role ROLE [--after X ...] --summary '<text>'
           [--actor ROLE]
       npm run task:log -- <task-id> bind --execution X --session CLIENT:SESSION
           --trace PATH --start SELECTOR [--actor ROLE]
       npm run task:log -- <task-id> finish --execution X --end SELECTOR
           --outcome ${OUTCOMES.join('|')} [--exit-code N] [--summary '<text>']
           [--actor ROLE]
       npm run task:log -- <task-id> finish --execution X --no-trace
           --outcome failed --summary '<text>' [--actor ROLE]

Appends one JSON line to the task's log:
  <main checkout>/.dev/tasks/<task-id>/events.jsonl

The main checkout is resolved through Git's common directory, so the command
writes to the same file from any linked worktree and the log survives worktree
cleanup. The log is local, ignored by Git, and readable only by its owner
(folders 0700, file 0600). Rows are never rewritten; their order is their
position in the file. The command contacts no service.

<task-id> is the task folder name and <event> the event kind. Both are
${TOKEN_FORM}.

Notes (any event except dispatch, bind, finish; for example assignment,
decision, review, blocker, completion):
  --summary TEXT   Required. Short factual description, at most ${SUMMARY_LIMIT} characters.
  --actor ROLE     Role recording the event (default: ${DEFAULT_ACTOR}).
  --session ID     Session the event concerns.
  --node NODE      Plan node the event concerns.
  --model NAME     Model that was observed; leave out when not observed.
  --effort LEVEL   Effort that was observed; leave out when not observed.
  --evidence REF   Commit, path, URL or other reference. May be repeated, up to
                   ${EVIDENCE_LIMIT} times.
  Each note records timestamp (UTC), task_id, actor, event and summary, plus the
  optional values given (at most ${VALUE_LIMIT} characters each).

Execution index (schema 2). One execution is one actually dispatched launch or
resume turn, registered by dispatch, bind and finish under a task-local ID.
CLIENT is claude or codex; SESSION is the native session ID.
  dispatch  Before invoking the client: who hands off (--from) to which session
            (--to; CLIENT:new for a first launch) in which role. --after names
            each earlier finished execution whose result this one consumes.
  bind      Once the native input exists: the session that received it, its
            native session file (--trace, absolute path) and the input record.
              claude  --start ${SELECTOR_FORMS.claude.start}
              codex   --start ${SELECTOR_FORMS.codex.start}
  finish    After the result is observed: the last native record and outcome.
              claude  --end ${SELECTOR_FORMS.claude.end}
              codex   --end ${SELECTOR_FORMS.codex.end}
            A turn with a native terminal record must end there. A failed or
            cancelled turn without one must end at the last record of that
            turn, and is recorded as partial; records a later resume of the
            session adds belong to the later turn. --no-trace closes a failed
            launch that produced no native record; it is recorded as a gap.
  --actor ROLE on any of the three records who wrote the row (default:
  ${DEFAULT_ACTOR}). It is a label and grants nothing.
  Each record has schema 2, timestamp (UTC, when appended), task_id, actor,
  event and execution_id; bind and finish add the identifiers, position and
  timestamp read from the native record, never its content.
  Rejected, with nothing appended: a repeated or out-of-order dispatch, bind or
  finish; --after naming an execution not yet finished; a binding that differs
  from the dispatched client or session, reuses a bound native start, or
  precedes its dispatch; a selector that is absent, not unique, in another
  session or outside the turn; a partial end that is not the turn's last
  record. "npm run task:trace -- <task-id> --session CLIENT:SESSION --trace
  PATH" lists the exact selectors of a session.

Values are stored exactly as given; nothing is redacted. Do not log secrets,
credentials, raw prompts or private user data. A task's log has one writer at
a time, normally the orchestrator, appending one record at a time; other roles
report their context to the writer.

Exit status: 0 appended; 1 record rejected, or the main checkout or log could
not be resolved or written; 2 usage error.`;

class UsageError extends Error {}

function requireToken(label, value) {
  if (value === undefined) throw new UsageError(`missing ${label}`);
  if (!isToken(value)) throw new UsageError(`${label} must be ${TOKEN_FORM}; got ${JSON.stringify(value)}`);
  return value;
}

function requireText(option, value, limit) {
  if (value.trim() === '') throw new UsageError(`--${option} must not be empty`);
  if (value.length > limit) throw new UsageError(`--${option} is ${value.length} characters; the limit is ${limit}`);
  return value;
}

function noteRecord(taskId, event, values) {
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

// Builds the record as far as the command line determines it. Native
// identifiers and the partial flag are filled in by `register`.
function indexRecord(taskId, event, values) {
  const need = (option) => {
    if (values[option] === undefined) throw new UsageError(`${event} needs --${option}`);
    return values[option];
  };
  const summary = () => requireText('summary', need('summary'), SUMMARY_LIMIT);
  const record = {
    schema: 2,
    timestamp: new Date().toISOString(),
    task_id: taskId,
    actor: requireText('actor', values.actor ?? DEFAULT_ACTOR, VALUE_LIMIT),
    event,
    execution_id: requireToken('--execution', need('execution')),
  };
  if (event === 'dispatch') {
    const from = need('from');
    const to = need('to');
    const after = values.after ?? [];
    if (!parseSessionRef(from)) throw new UsageError('--from must be claude:<session id> or codex:<session id>');
    if (!parseSessionRef(to, {allowNew: true})) throw new UsageError('--to must be claude:<session id>, codex:<session id>, claude:new or codex:new');
    after.forEach((id) => requireToken('--after', id));
    if (new Set(after).size !== after.length) throw new UsageError('--after names the same execution more than once');
    return {...record, from, to, role: requireToken('--role', need('role')), after, summary: summary()};
  }
  if (event === 'bind') {
    const session = need('session');
    const trace = need('trace');
    const start = need('start');
    const reference = parseSessionRef(session);
    if (!reference) throw new UsageError('--session must be claude:<session id> or codex:<session id>');
    if (!path.isAbsolute(trace)) throw new UsageError('--trace must be an absolute path to the native session file');
    if (!selectorId(reference.client, 'start', start)) throw new UsageError(`--start for a ${reference.client} session is ${SELECTOR_FORMS[reference.client].start}`);
    return {...record, session, trace: path.resolve(trace), start: {selector: start}};
  }
  const outcome = need('outcome');
  if (!OUTCOMES.includes(outcome)) throw new UsageError(`--outcome must be one of ${OUTCOMES.join(', ')}`);
  if (values['no-trace']) {
    if (values.end !== undefined || values['exit-code'] !== undefined) throw new UsageError('--no-trace cannot be combined with --end or --exit-code');
    if (outcome !== 'failed') throw new UsageError('--no-trace needs --outcome failed');
    return {...record, outcome, no_trace: true, summary: summary()};
  }
  const exit = values['exit-code'];
  if (exit !== undefined && !(/^\d{1,3}$/.test(exit) && Number(exit) <= 255)) throw new UsageError('--exit-code must be an integer from 0 to 255');
  return {
    ...record,
    end: {selector: need('end')},
    outcome,
    partial: undefined,
    ...(exit !== undefined && {exit_code: Number(exit)}),
    ...(values.summary !== undefined && {summary: summary()}),
  };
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
  const taskId = requireToken('<task-id>', positionals[0]);
  const event = requireToken('<event>', positionals[1]);
  const indexed = Object.hasOwn(INDEX_OPTIONS, event);
  const stray = given.find((name) => !(indexed ? INDEX_OPTIONS[event] : NOTE_OPTIONS).includes(name));
  if (stray) throw new UsageError(`--${stray} is not an option of ${indexed ? event : `a ${event} note`}`);
  return indexed ? indexRecord(taskId, event, values) : noteRecord(taskId, event, values);
}

// Admits a dispatch, bind or finish only if the index stays consistent with it
// and, for a bound execution, the native file confirms the boundary. Fills in
// what was read from the native record. Throws without writing otherwise.
function register(mainCheckout, record) {
  const index = readIndex(mainCheckout, record.task_id);
  const damaged = index.rows.filter((row) => row.malformed).map((row) => `#${row.sequence} ${row.malformed}`);
  if (index.unterminated) damaged.push('the final row is not terminated by a newline');
  if (damaged.length) throw new Error(`the index cannot take ${record.event} records until it is repaired: ${damaged.join('; ')}`);
  const sequence = index.rows.length + 1;
  const analysis = analyzeIndex(record.task_id, [...index.rows, {sequence, record}]);
  const conflicts = analysis.problems.filter((problem) => problem.sequence === sequence).map((problem) => problem.message);
  if (conflicts.length) throw new Error(`${record.event} of ${record.execution_id} rejected: ${conflicts.join('; ')}`);
  if (record.event === 'dispatch' || record.no_trace) return;
  const check = verifyExecution(analysis.executions.get(record.execution_id), loadNative);
  if (check.problems.length) throw new Error(`${record.event} of ${record.execution_id} rejected: ${check.problems.join('; ')}`);
  if (record.event === 'bind') {
    record.start = check.native.start;
  } else {
    record.end = check.native.end;
    record.partial = check.coverage === 'partial';
  }
}

function appendEvent(mainCheckout, record) {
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
    const mainCheckout = resolveMainCheckout();
    if (record.schema === 2) register(mainCheckout, record);
    const file = appendEvent(mainCheckout, record);
    console.log(`Appended to ${file}\n${JSON.stringify(record)}`);
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`task:log: ${error.message}\nUse --help for the note, dispatch, bind and finish forms.`);
      return 2;
    }
    console.error(`task:log: ${error.message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
