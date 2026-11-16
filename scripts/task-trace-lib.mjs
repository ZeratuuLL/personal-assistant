// Shared reading and validation for a task's execution index and the native
// session files it points at. The index is <main checkout>/.dev/tasks/<task-id>/
// events.jsonl; native Claude and Codex session files stay the only transcript
// store. Nothing here copies message text, tool input or tool output: native
// records are reduced to identifiers, positions, record kinds and timestamps as
// they are parsed, and diagnostics name line numbers, never line content.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

export const TOKEN_LIMIT = 64;
const TOKEN = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const SESSION_REF = new RegExp(`^(claude|codex):(${UUID}|new)$`);
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const SELECTORS = {
  claude: {start: new RegExp(`^uuid:(${UUID})$`), end: new RegExp(`^uuid:(${UUID})$`)},
  codex: {start: new RegExp(`^turn:(${UUID})$`), end: /^ordinal:(0|[1-9]\d{0,14})$/},
};
export const SELECTOR_FORMS = {
  claude: {start: 'uuid:<input uuid>', end: 'uuid:<final assistant uuid>'},
  codex: {start: 'turn:<turn_id>', end: 'ordinal:<n>'},
};
export const OUTCOMES = ['completed', 'failed', 'cancelled'];

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== '';
export const isToken = (value) => typeof value === 'string' && value.length <= TOKEN_LIMIT && TOKEN.test(value);
export const isTimestamp = (value) => typeof value === 'string' && TIMESTAMP.test(value) && !Number.isNaN(Date.parse(value));
// Native strings shown to the operator are identifiers and record kinds only.
const safe = (value) => String(value).replace(/[^A-Za-z0-9_.:+/-]/g, '?').slice(0, 80);

// "claude:<session id>", "codex:<session id>" or, for a first launch, "<client>:new".
export function parseSessionRef(value, {allowNew = false} = {}) {
  const match = typeof value === 'string' ? SESSION_REF.exec(value) : null;
  if (!match || (match[2] === 'new' && !allowNew)) return null;
  return {client: match[1], session: match[2]};
}

export function selectorId(client, boundary, value) {
  const match = typeof value === 'string' ? SELECTORS[client][boundary].exec(value) : null;
  return match ? match[1] : null;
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

export function indexPaths(mainCheckout, taskId) {
  const tasks = path.join(mainCheckout, '.dev', 'tasks');
  const folder = path.join(tasks, taskId);
  return {tasks, folder, file: path.join(folder, 'events.jsonl')};
}

// A symlinked folder would move the index outside the main checkout's .dev/tasks.
export function assertContained(mainCheckout, taskId) {
  const {folder} = indexPaths(mainCheckout, taskId);
  if (fs.realpathSync(folder) !== path.join(fs.realpathSync(mainCheckout), '.dev', 'tasks', taskId)) {
    throw new Error(`${folder} resolves outside the main checkout's .dev/tasks`);
  }
}

// Reads the index without creating or changing anything. A row's sequence is
// its append position (1-based line number), the only ordering the index has.
export function readIndex(mainCheckout, taskId) {
  const {file} = indexPaths(mainCheckout, taskId);
  let text;
  try {
    assertContained(mainCheckout, taskId);
    const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      text = fs.readFileSync(descriptor, 'utf8');
    } finally {
      fs.closeSync(descriptor);
    }
  } catch (error) {
    if (error.code === 'ENOENT') return {file, exists: false, rows: [], unterminated: false};
    throw error;
  }
  const lines = text.split('\n');
  const unterminated = lines.at(-1) !== '';
  if (!unterminated) lines.pop();
  const rows = lines.map((line, position) => {
    const sequence = position + 1;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      return {sequence, malformed: 'row is not valid JSON'};
    }
    return isObject(record) ? {sequence, record} : {sequence, malformed: 'row is not a JSON object'};
  });
  return {file, exists: true, rows, unterminated};
}

function shapeProblems(taskId, record) {
  const problems = [];
  if (!isTimestamp(record.timestamp)) problems.push('timestamp is not a valid time');
  if (record.task_id !== taskId) problems.push(`task_id is not ${taskId}`);
  if (!nonEmpty(record.actor)) problems.push('actor is missing');
  if (!isToken(record.execution_id)) problems.push('execution_id is not a valid token');
  if (record.event === 'dispatch') {
    if (!parseSessionRef(record.from)) problems.push('from is not CLIENT:SESSION');
    if (!parseSessionRef(record.to, {allowNew: true})) problems.push('to is not CLIENT:SESSION or CLIENT:new');
    if (!isToken(record.role)) problems.push('role is not a valid token');
    if (!Array.isArray(record.after) || !record.after.every(isToken) || new Set(record.after).size !== record.after.length) {
      problems.push('after is not a list of distinct execution IDs');
    }
    if (!nonEmpty(record.summary)) problems.push('summary is missing');
  } else if (record.event === 'bind') {
    const session = parseSessionRef(record.session);
    if (!session) problems.push('session is not CLIENT:SESSION');
    if (typeof record.trace !== 'string' || !path.isAbsolute(record.trace)) problems.push('trace is not an absolute path');
    if (session && !selectorId(session.client, 'start', record.start?.selector)) {
      problems.push(`start selector is not ${SELECTOR_FORMS[session.client].start}`);
    }
  } else if (record.event === 'finish') {
    if (!OUTCOMES.includes(record.outcome)) problems.push(`outcome is not one of ${OUTCOMES.join(', ')}`);
    if (record.no_trace === true) {
      if (record.outcome !== 'failed') problems.push('a finish without a native trace must have outcome failed');
      if (record.end !== undefined) problems.push('a finish without a native trace cannot carry an end boundary');
      if (!nonEmpty(record.summary)) problems.push('a finish without a native trace needs a summary');
    } else if (typeof record.end?.selector !== 'string') {
      problems.push('end selector is missing');
    }
    if (record.exit_code !== undefined && !Number.isSafeInteger(record.exit_code)) problems.push('exit_code is not an integer');
    if (record.partial !== undefined && typeof record.partial !== 'boolean') problems.push('partial is not true or false');
  } else {
    problems.push('event is not dispatch, bind or finish');
  }
  return problems;
}

// Replays the index in append order. Rows without "schema" are notes outside
// the index. A schema 2 row that is malformed or breaks the lifecycle is
// reported with its sequence and not applied, so later rows cannot build on it.
export function analyzeIndex(taskId, rows) {
  const executions = new Map();
  const starts = new Map();
  const unindexed = [];
  const problems = [];
  let firstIndexed;
  let latestTime;
  for (const row of rows) {
    const {sequence, record} = row;
    const report = (message, executionId) => problems.push({sequence, ...(executionId && {execution_id: executionId}), message});
    if (row.malformed) {
      report(row.malformed);
      continue;
    }
    if (record.schema === undefined) {
      unindexed.push(row);
      continue;
    }
    firstIndexed ??= sequence;
    if (record.schema !== 2) {
      report('schema is not 2');
      continue;
    }
    const id = isToken(record.execution_id) ? record.execution_id : undefined;
    const shape = shapeProblems(taskId, record);
    if (shape.length) {
      shape.forEach((message) => report(message, id));
      continue;
    }
    const time = Date.parse(record.timestamp);
    if (latestTime !== undefined && time < latestTime) report('timestamp is earlier than an indexed row appended before it', id);
    latestTime = Math.max(latestTime ?? time, time);

    const execution = executions.get(id);
    if (record.event === 'dispatch') {
      if (execution) {
        report(`duplicate dispatch: the execution was dispatched at #${execution.dispatch.sequence}`, id);
        continue;
      }
      for (const predecessor of record.after) {
        const earlier = executions.get(predecessor);
        if (!earlier) report(`after names ${predecessor}, which is not an earlier execution`, id);
        else if (!earlier.finish) report(`after names ${predecessor}, which was not finished before this dispatch`, id);
      }
      executions.set(id, {execution_id: id, dispatch: row, bind: null, finish: null});
    } else if (!execution) {
      report(`${record.event} without an earlier dispatch`, id);
    } else if (execution.finish) {
      report(`${record.event} after the execution was finished at #${execution.finish.sequence}`, id);
    } else if (record.event === 'bind') {
      const declared = parseSessionRef(execution.dispatch.record.to, {allowNew: true});
      const bound = parseSessionRef(record.session);
      const key = `${record.session} ${record.start.selector}`;
      if (execution.bind) report(`duplicate bind: the execution was bound at #${execution.bind.sequence}`, id);
      else if (declared.client !== bound.client) report(`bound to a ${bound.client} session, but the dispatch declared ${declared.client}`, id);
      else if (declared.session !== 'new' && declared.session !== bound.session) report(`bound to ${record.session}, but the dispatch resumed ${execution.dispatch.record.to}`, id);
      else if (starts.has(key)) report(`native start ${record.start.selector} of ${record.session} already belongs to execution ${starts.get(key)}`, id);
      else {
        starts.set(key, id);
        execution.bind = row;
      }
    } else if (record.no_trace === true) {
      if (execution.bind) report(`a finish without a native trace conflicts with the binding at #${execution.bind.sequence}; close it with an end boundary`, id);
      else execution.finish = row;
    } else if (!execution.bind) {
      report('finish with an end boundary before any bind', id);
    } else {
      const {client} = parseSessionRef(execution.bind.record.session);
      if (!selectorId(client, 'end', record.end.selector)) report(`end selector is not ${SELECTOR_FORMS[client].end}`, id);
      else execution.finish = row;
    }
  }
  return {executions, starts, unindexed, firstIndexed, problems};
}

// Parses a JSONL file line by line, handing each record to `reduce` so only
// what it keeps stays in memory. A last line without a newline that does not
// parse is a session still being written, not damage.
function readRecords(file, reduce) {
  let text;
  try {
    if (!fs.statSync(file).isFile()) return {error: 'it is not a regular file'};
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    return {error: error.code === 'ENOENT' ? 'the file does not exist' : `it cannot be read (${safe(error.code ?? 'error')})`};
  }
  const lines = text.split('\n');
  const terminated = lines.at(-1) === '';
  if (terminated) lines.pop();
  const damage = [];
  const notes = [];
  lines.forEach((line, position) => {
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      value = undefined;
    }
    if (isObject(value)) reduce(position + 1, value);
    else if (!terminated && position === lines.length - 1) notes.push(`line ${position + 1} is an incomplete final line; the session may still be writing`);
    else damage.push(`line ${position + 1} is not a valid JSON record`);
  });
  return {lines: lines.length, damage, notes};
}

// Claude: records form a parentUuid chain. A dispatched input is a user record
// that is neither a tool result nor client-injected (isMeta). Each content
// block of a response is its own record sharing message.id and stop_reason, so
// the end of a terminal response is the last record of an end_turn message.
function loadClaude(file) {
  const records = [];
  const read = readRecords(file, (line, value) => {
    if (typeof value.uuid !== 'string') return;
    const message = isObject(value.message) ? value.message : {};
    const blocks = Array.isArray(message.content)
      ? message.content.map((block) => (isObject(block) && typeof block.type === 'string' ? block.type : 'unknown'))
      : [typeof message.content === 'string' ? 'text' : 'none'];
    const assistant = value.type === 'assistant';
    records.push({
      line,
      uuid: value.uuid,
      parent: typeof value.parentUuid === 'string' ? value.parentUuid : null,
      kind: `${safe(value.type)} ${safe([...new Set(blocks)].join('+'))}`,
      timestamp: isTimestamp(value.timestamp) ? value.timestamp : null,
      sessionId: value.sessionId,
      input: value.type === 'user' && value.isMeta !== true && !blocks.includes('tool_result'),
      messageId: assistant && typeof message.id === 'string' ? message.id : null,
      stop: assistant && typeof message.stop_reason === 'string' ? message.stop_reason : null,
      turnIndex: Number.isSafeInteger(value.turnPosition?.turnIndex) ? value.turnPosition.turnIndex : null,
    });
  });
  if (read.error) return read;

  const byUuid = new Map();
  const repeated = new Set();
  const children = new Map();
  const lastOfMessage = new Map();
  for (const record of records) {
    if (byUuid.has(record.uuid)) repeated.add(record.uuid);
    else byUuid.set(record.uuid, record);
    if (record.parent) children.set(record.parent, [...(children.get(record.parent) ?? []), record]);
    if (record.messageId) lastOfMessage.set(record.messageId, record);
  }
  const select = (sessionId, uuid, problems) => {
    const record = byUuid.get(uuid);
    if (!record) problems.push(`no record has uuid ${uuid}`);
    else if (repeated.has(uuid)) problems.push(`uuid ${uuid} is not unique in the file`);
    else if (record.sessionId !== sessionId) problems.push(`the record with uuid ${uuid} belongs to another session`);
    else if (!record.timestamp) problems.push(`the record with uuid ${uuid} has no valid timestamp`);
    else return record;
    return null;
  };
  // Everything that descends from an input without passing another input.
  const segment = (input) => {
    const members = [];
    const seen = new Set([input.uuid]);
    const queue = [input];
    while (queue.length) {
      for (const child of children.get(queue.pop().uuid) ?? []) {
        if (child.input || seen.has(child.uuid)) continue;
        seen.add(child.uuid);
        members.push(child);
        queue.push(child);
      }
    }
    return members;
  };
  const terminals = (members) => members.filter((record) => record.stop === 'end_turn' && lastOfMessage.get(record.messageId) === record);
  const lastOf = (input, members) => members.reduce((latest, record) => (record.line > latest.line ? record : latest), input);
  const boundary = (record) => ({selector: `uuid:${record.uuid}`, uuid: record.uuid, native_timestamp: record.timestamp});

  return {
    ...read,
    overview: `${read.lines} lines, ${records.length} conversation records`,
    identity(sessionId) {
      const own = records.filter((record) => record.sessionId === sessionId).length;
      if (own === 0) return {problems: [`the file holds no record of session ${sessionId}`], notes: []};
      return {problems: [], notes: own === records.length ? [] : [`${records.length - own} conversation records belong to other sessions and are not listed`]};
    },
    resolveStart(sessionId, selector) {
      const problems = [];
      const record = select(sessionId, selectorId('claude', 'start', selector), problems);
      if (!record) return {problems};
      if (!record.input) return {problems: [`${selector} is a ${record.kind} record, not a dispatched input`]};
      return {problems, info: boundary(record)};
    },
    resolveEnd(sessionId, start, selector) {
      const problems = [];
      const record = select(sessionId, selectorId('claude', 'end', selector), problems);
      if (!record) return {problems};
      let hops = 0;
      const seen = new Set();
      for (let cursor = record; cursor.uuid !== start.uuid; hops += 1) {
        if (cursor.input) return {problems: [`${selector} reaches another dispatched input (uuid:${safe(cursor.uuid)}) before the bound start`]};
        const parent = cursor.parent && !seen.has(cursor.parent) ? byUuid.get(cursor.parent) : undefined;
        if (!parent) return {problems: [`the parent chain of ${selector} does not lead back to the bound start`]};
        seen.add(cursor.uuid);
        cursor = parent;
      }
      const input = byUuid.get(start.uuid);
      const members = segment(input);
      const finals = terminals(members);
      if (finals.length && !finals.includes(record)) {
        const earlier = record.messageId && finals.some((final) => final.messageId === record.messageId);
        return {problems: [`the turn has a terminal response ending at ${finals.map((final) => `uuid:${safe(final.uuid)}`).join(' or ')}; ${earlier ? `${selector} is an earlier block of that response` : 'use it as the end boundary'}`]};
      }
      // Without a terminal response the only honest end is the turn's last
      // record. The turn stops at the next input, so a later resume of the
      // session does not move it.
      const last = lastOf(input, members);
      if (finals.length === 0 && record !== last) {
        return {problems: [`the turn has no terminal response, so a partial end must be its last record, uuid:${safe(last.uuid)}`]};
      }
      return {problems, info: boundary(record), terminal: finals.length > 0, records: hops + 1};
    },
    turns(sessionId) {
      return records.filter((record) => record.input && record.sessionId === sessionId).map((input) => {
        const members = segment(input);
        const last = lastOf(input, members);
        return {
          start: {...boundary(input), ...(input.turnIndex !== null && {turn_index: input.turnIndex})},
          terminals: terminals(members).map((record) => ({...boundary(record), kind: record.kind})),
          last: {...boundary(last), kind: last.kind},
          records: members.length + 1,
        };
      });
    },
  };
}

// Codex: every record has a unique increasing ordinal. A turn is the
// event_msg/task_started and task_complete pair sharing a turn_id. A spawned
// session's file begins with its own session_meta and then a copy of parent
// history; subagent_history_start_ordinal marks where its own records begin.
function loadCodex(file) {
  const byOrdinal = new Map();
  const metas = [];
  const started = [];
  const completed = [];
  const damage = [];
  let highest = -1;
  const read = readRecords(file, (line, value) => {
    const ordinal = value.ordinal;
    if (!Number.isSafeInteger(ordinal) || ordinal < 0) {
      damage.push(`line ${line} has no record ordinal`);
      return;
    }
    if (ordinal <= highest) damage.push(`line ${line} has an ordinal that does not increase`);
    highest = Math.max(highest, ordinal);
    const payload = isObject(value.payload) ? value.payload : {};
    const record = {
      ordinal,
      timestamp: isTimestamp(value.timestamp) ? value.timestamp : null,
      kind: safe(`${value.type}${typeof payload.type === 'string' ? `/${payload.type}` : ''}`),
    };
    if (!byOrdinal.has(ordinal)) byOrdinal.set(ordinal, record);
    if (value.type === 'session_meta') metas.push({id: payload.id, historyStart: payload.subagent_history_start_ordinal});
    else if (value.type === 'event_msg' && payload.type === 'task_started') started.push({...record, turnId: payload.turn_id});
    else if (value.type === 'event_msg' && payload.type === 'task_complete') completed.push({...record, turnId: payload.turn_id});
  });
  if (read.error) return read;

  const marked = Number.isSafeInteger(metas[0]?.historyStart);
  const ownStart = marked ? metas[0].historyStart : 0;
  const ownTurns = started.filter((record) => record.ordinal >= ownStart);
  const boundary = (record, turnId) => ({selector: undefined, turn_id: turnId, ordinal: record.ordinal, native_timestamp: record.timestamp});
  // The records a turn owns: from its start up to the next own turn, without
  // the thread_settings_applied record a later launch writes just before its
  // task_started. A later resume of the session therefore does not move the
  // turn's last record.
  const extent = (start) => {
    const next = ownTurns.find((record) => record.ordinal > start.ordinal);
    const natives = completed.filter((record) => record.turnId === start.turn_id && record.ordinal > start.ordinal);
    const owned = [...byOrdinal.keys()].filter((ordinal) => ordinal >= start.ordinal && (!next || ordinal < next.ordinal));
    while (owned.length > 1 && byOrdinal.get(owned.at(-1)).kind === 'event_msg/thread_settings_applied') owned.pop();
    return {natives, last: owned.at(-1)};
  };

  return {
    ...read,
    damage: [...read.damage, ...damage],
    overview: `${read.lines} lines, ordinals ${byOrdinal.size ? `${Math.min(...byOrdinal.keys())}-${highest}` : 'none'}${ownStart > 0 ? `; own history starts at ordinal ${ownStart}, earlier records are inherited parent history and cannot be selected` : ''}`,
    identity(sessionId) {
      if (metas.length === 0) return {problems: ['the file has no session_meta record'], notes: []};
      if (metas[0].id !== sessionId) return {problems: [`the file's first session_meta does not name session ${sessionId}`], notes: []};
      if (!marked && metas.some((meta) => meta.id !== sessionId)) {
        return {problems: ['the file holds another session\'s metadata without marking where its own history starts; inherited records cannot be told apart'], notes: []};
      }
      return {problems: [], notes: []};
    },
    resolveStart(sessionId, selector) {
      const turnId = selectorId('codex', 'start', selector);
      const matches = ownTurns.filter((record) => record.turnId === turnId);
      if (matches.length === 0) {
        const inherited = started.some((record) => record.turnId === turnId);
        return {problems: [inherited ? `turn ${turnId} is in inherited parent history (before ordinal ${ownStart}), not in this session's own history` : `no task_started has turn_id ${turnId}`]};
      }
      if (matches.length > 1) return {problems: [`turn_id ${turnId} starts more than one turn in the file`]};
      if (!matches[0].timestamp) return {problems: [`the task_started of turn ${turnId} has no valid timestamp`]};
      return {problems: [], info: {...boundary(matches[0], turnId), selector}};
    },
    resolveEnd(sessionId, start, selector) {
      const ordinal = Number(selectorId('codex', 'end', selector));
      const record = byOrdinal.get(ordinal);
      if (!record) return {problems: [`no record has ordinal ${ordinal}`]};
      if (!record.timestamp) return {problems: [`the record at ordinal ${ordinal} has no valid timestamp`]};
      const {natives, last} = extent(start);
      if (natives.length > 1) return {problems: [`turn ${start.turn_id} has more than one task_complete`]};
      if (natives.length === 1 && natives[0].ordinal !== ordinal) {
        return {problems: [`the turn's task_complete is ordinal:${natives[0].ordinal}; use it as the end boundary`]};
      }
      if (natives.length === 0 && ordinal !== last) {
        return {problems: [`the turn has no task_complete, so a partial end must be its last record, ordinal:${last}`]};
      }
      return {problems: [], info: {...boundary(record, start.turn_id), selector}, terminal: natives.length === 1, records: ordinal - start.ordinal + 1};
    },
    turns() {
      return ownTurns.filter((record) => typeof record.turnId === 'string').map((record) => {
        const start = {...boundary(record, safe(record.turnId)), selector: `turn:${safe(record.turnId)}`};
        const {natives, last} = extent(start);
        const end = (entry) => ({...boundary(entry, start.turn_id), selector: `ordinal:${entry.ordinal}`, kind: entry.kind});
        return {start, terminals: natives.map(end), last: end(byOrdinal.get(last)), records: last - record.ordinal + 1};
      });
    },
  };
}

export function loadNative(client, file) {
  return client === 'claude' ? loadClaude(file) : loadCodex(file);
}

// Checks one execution's native reference against the file it names. Returns
// what the file establishes (`native`), reference faults (`problems`) and, when
// the lifecycle is simply not complete yet, `pending`. Coverage is "full" for a
// start-to-terminal reference, "partial" for a failed or cancelled execution
// closed at a last-record boundary, and "gap" when no native trace exists.
export function verifyExecution(execution, load) {
  const dispatch = execution.dispatch.record;
  const bind = execution.bind?.record;
  const finish = execution.finish?.record;
  const state = finish ? 'finished' : bind ? 'bound' : 'dispatched';
  if (!bind) {
    return finish
      ? {state, coverage: 'gap', native: null, problems: [], pending: null}
      : {state, coverage: null, native: null, problems: [], pending: 'dispatched but not bound to a native session and not finished'};
  }
  const pending = finish ? null : 'bound but not finished';
  const {client, session} = parseSessionRef(bind.session);
  const native = {session: bind.session, trace: bind.trace, start: null, end: null, records: null};
  const done = (problems, coverage = null) => ({state, coverage: problems.length ? null : coverage, native, problems, pending});
  const file = load(client, bind.trace);
  if (file.error) return done([`native session file ${bind.trace} cannot be checked: ${file.error}`]);
  const problems = [...file.damage, ...file.identity(session).problems].map((message) => `native session file: ${message}`);
  const drift = (label, recorded, found) => {
    for (const key of Object.keys(recorded)) {
      if (key in found && recorded[key] !== found[key]) problems.push(`recorded ${label} ${key} no longer matches the native file`);
    }
  };

  const start = file.resolveStart(session, bind.start.selector);
  if (!start.info) return done([...problems, ...start.problems.map((message) => `start: ${message}`)]);
  native.start = start.info;
  drift('start', bind.start, start.info);
  if (Date.parse(start.info.native_timestamp) < Date.parse(dispatch.timestamp)) {
    problems.push(`native start ${start.info.native_timestamp} is earlier than its dispatch registered at ${dispatch.timestamp}; a dispatch cannot bind to an earlier turn`);
  }
  if (!finish) return done(problems);

  const end = file.resolveEnd(session, start.info, finish.end.selector);
  if (!end.info) return done([...problems, ...end.problems.map((message) => `end: ${message}`)]);
  native.end = end.info;
  native.records = end.records;
  drift('end', finish.end, end.info);
  if (!end.terminal && finish.outcome === 'completed') {
    problems.push('end: outcome completed needs the turn\'s native terminal record, and the turn has none; it can only close as failed or cancelled');
  }
  if (finish.partial !== undefined && finish.partial === end.terminal) {
    problems.push(`recorded partial ${finish.partial} no longer matches the native file`);
  }
  return done(problems, end.terminal ? 'full' : 'partial');
}
