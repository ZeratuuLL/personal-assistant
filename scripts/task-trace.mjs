#!/usr/bin/env node
// Read-only views of a task's execution index: the ordered reconstruction of
// its registered executions, and the boundary candidates of one native session
// file. Prints identifiers, positions, record kinds, timestamps and the index's
// own summaries; never message text, tool input or tool output.
import path from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {
  analyzeIndex, isTimestamp, isToken, loadNative, parseSessionRef, readIndex, resolveMainCheckout,
  SELECTOR_FORMS, TOKEN_LIMIT, verifyExecution,
} from './task-trace-lib.mjs';

const HELP = `Usage: npm run task:trace -- <task-id> [--json]
       npm run task:trace -- <task-id> --session CLIENT:SESSION --trace PATH

Reads <main checkout>/.dev/tasks/<task-id>/events.jsonl and the native session
files it names. Writes nothing and copies no transcript: output is identifiers,
positions, record kinds, timestamps and the index's own summaries.

<task-id> [--json]
  Reconstructs the registered executions in append order: each dispatch with
  its source, destination, role and predecessors, its binding to a native
  session, its outcome, and the actor that wrote each row. Every bound
  reference is checked against the native file: session identity, unique
  start, end reached from the start without crossing another turn, and
  recorded values still matching. Coverage is
    full     start to the turn's native terminal record
    partial  failed or cancelled turn with no terminal record, closed at the
             last record of that turn (not of the file: later resumes of the
             session are later turns)
    gap      finished without any native trace
  Rows written before indexing began are reported as legacy unindexed history,
  outside coverage. Unregistered activity is not covered and cannot be shown
  absent. --json prints the same reconstruction as one JSON document.

<task-id> --session CLIENT:SESSION --trace PATH
  Lists the turns of one native session file with the exact selectors to use
  with task:log bind and finish, and the execution each turn is already bound
  to in this task. CLIENT is claude or codex; PATH is absolute. Only the named
  file is read.
    claude  --start ${SELECTOR_FORMS.claude.start}   --end ${SELECTOR_FORMS.claude.end}
    codex   --start ${SELECTOR_FORMS.codex.start}          --end ${SELECTOR_FORMS.codex.end}

Exit status:
  0  every indexed execution is finished and its reference is valid (failed,
     partial and gap executions are valid registrations), or candidates listed
  1  missing index, malformed or conflicting rows, unbound or unfinished
     executions, or a native file that is missing, damaged or does not match
  2  usage error`;

class UsageError extends Error {}

function reconstruct(taskId) {
  const index = readIndex(resolveMainCheckout(), taskId);
  if (!index.exists) throw new Error(`no index for task ${taskId} at ${index.file}`);
  const analysis = analyzeIndex(taskId, index.rows);
  const problems = analysis.problems.map(({sequence, execution_id, message}) => ({sequence, ...(execution_id && {execution_id}), message}));
  if (index.unterminated) problems.push({sequence: index.rows.length, message: 'final row is not terminated by a newline'});

  const files = new Map();
  const load = (client, file) => {
    const key = `${client} ${file}`;
    if (!files.has(key)) files.set(key, loadNative(client, file));
    return files.get(key);
  };
  const executions = [...analysis.executions.values()].map((execution) => {
    const check = verifyExecution(execution, load);
    const {dispatch, bind, finish} = execution;
    const registered = (row) => ({sequence: row.sequence, timestamp: row.record.timestamp, actor: row.record.actor});
    for (const message of check.problems) problems.push({sequence: (finish ?? bind ?? dispatch).sequence, execution_id: execution.execution_id, message});
    if (check.pending) problems.push({sequence: (bind ?? dispatch).sequence, execution_id: execution.execution_id, message: check.pending});
    return {
      execution_id: execution.execution_id,
      state: check.state,
      coverage: check.coverage,
      valid: check.problems.length === 0,
      dispatch: {...registered(dispatch), from: dispatch.record.from, to: dispatch.record.to, role: dispatch.record.role, after: dispatch.record.after, summary: dispatch.record.summary},
      bind: bind && {...registered(bind), session: bind.record.session, trace: bind.record.trace, start: check.native?.start ?? {selector: bind.record.start.selector}},
      finish: finish && {
        ...registered(finish),
        outcome: finish.record.outcome,
        ...(finish.record.exit_code !== undefined && {exit_code: finish.record.exit_code}),
        ...(finish.record.no_trace ? {no_trace: true} : {end: check.native?.end ?? {selector: finish.record.end.selector}, native_records: check.native?.records ?? null}),
        ...(typeof finish.record.summary === 'string' && {summary: finish.record.summary}),
      },
    };
  });

  const before = (row) => analysis.firstIndexed === undefined || row.sequence < analysis.firstIndexed;
  const legacy = analysis.unindexed.filter(before);
  const stamp = (row) => (isTimestamp(row?.record.timestamp) ? row.record.timestamp : null);
  const count = (test) => executions.filter(test).length;
  return {
    task_id: taskId,
    index: index.file,
    rows: index.rows.length,
    legacy_unindexed: {
      rows: legacy.length,
      first_sequence: legacy[0]?.sequence ?? null,
      last_sequence: legacy.at(-1)?.sequence ?? null,
      first_timestamp: stamp(legacy[0]),
      last_timestamp: stamp(legacy.at(-1)),
    },
    unindexed_notes: analysis.unindexed.filter((row) => !before(row)).map((row) => row.sequence),
    coverage: {
      full: count((entry) => entry.coverage === 'full'),
      partial: count((entry) => entry.coverage === 'partial'),
      gap: count((entry) => entry.coverage === 'gap'),
      open: count((entry) => entry.state !== 'finished'),
      invalid: count((entry) => !entry.valid),
    },
    executions,
    problems: problems.sort((a, b) => a.sequence - b.sequence),
    valid: problems.length === 0,
  };
}

function printReconstruction(report) {
  const {legacy_unindexed: legacy, coverage} = report;
  const byId = new Map(report.executions.map((entry) => [entry.execution_id, entry]));
  const outcomeOf = (entry) => (entry.finish ? `${entry.finish.outcome}, ${entry.coverage ?? 'invalid reference'}` : 'not finished');
  console.log(`Task ${report.task_id}: ${report.index} (${report.rows} rows)`);
  if (legacy.rows) {
    console.log(`Legacy unindexed history: rows #${legacy.first_sequence}-#${legacy.last_sequence}, ${legacy.first_timestamp ?? 'unknown'} to ${legacy.last_timestamp ?? 'unknown'}. Outside indexed coverage; its dispatch times and causal links are unknown.`);
  }
  if (report.unindexed_notes.length) console.log(`Unindexed notes since indexing began: ${report.unindexed_notes.map((sequence) => `#${sequence}`).join(' ')}`);
  console.log(`Indexed executions: ${report.executions.length} (${coverage.full} full, ${coverage.partial} partial, ${coverage.gap} gap, ${coverage.open} open, ${coverage.invalid} invalid)`);

  for (const entry of report.executions) {
    const {dispatch, bind, finish} = entry;
    const after = dispatch.after.length ? dispatch.after.map((id) => `${id} (${byId.has(id) ? outcomeOf(byId.get(id)) : 'unknown'})`).join(', ') : 'none';
    const head = (row, event) => `  #${row.sequence} ${row.timestamp} ${event.padEnd(8)} by ${row.actor}: `;
    console.log(`\n${entry.execution_id}  ${dispatch.role}  ${dispatch.from} -> ${dispatch.to}`);
    console.log(`${head(dispatch, 'dispatch')}after ${after}`);
    console.log(`      ${dispatch.summary}`);
    if (bind) {
      console.log(`${head(bind, 'bind')}${bind.session}  ${bind.trace}`);
      console.log(`      start ${bind.start.selector}${bind.start.native_timestamp ? `  native ${bind.start.native_timestamp}` : '  not verified'}`);
    }
    if (finish) {
      const exit = finish.exit_code === undefined ? '' : `, exit ${finish.exit_code}`;
      if (finish.no_trace) {
        console.log(`${head(finish, 'finish')}${finish.outcome}${exit}; GAP: no native trace exists for this execution`);
      } else {
        const coverageText = entry.coverage === 'full' ? 'full native trace' : entry.coverage === 'partial' ? 'PARTIAL native trace, closed at the turn\'s last record' : 'reference not valid';
        console.log(`${head(finish, 'finish')}${finish.outcome}${exit}; ${coverageText}`);
        console.log(`      end   ${finish.end.selector}${finish.end.native_timestamp ? `  native ${finish.end.native_timestamp}  (${finish.native_records} native records)` : '  not verified'}`);
      }
      if (finish.summary) console.log(`      ${finish.summary}`);
    } else {
      console.log(`  OPEN: ${bind ? 'bound but not finished' : 'not bound and not finished'}`);
    }
  }

  if (report.problems.length) {
    console.log(`\nProblems (${report.problems.length}):`);
    for (const problem of report.problems) console.log(`  #${problem.sequence}${problem.execution_id ? ` ${problem.execution_id}` : ''}: ${problem.message}`);
  } else {
    console.log('\nNo problems: every indexed execution is finished and its reference is valid.');
  }
  console.log('Unregistered activity is not covered by the index and cannot be shown absent.');
}

function listCandidates(taskId, sessionRef, trace) {
  const reference = parseSessionRef(sessionRef);
  if (!reference) throw new UsageError('--session must be claude:<session id> or codex:<session id>');
  if (!path.isAbsolute(trace)) throw new UsageError('--trace must be an absolute path to the native session file');
  const index = readIndex(resolveMainCheckout(), taskId);
  const {starts} = analyzeIndex(taskId, index.rows);
  const native = loadNative(reference.client, trace);
  if (native.error) throw new Error(`native session file ${trace} cannot be read: ${native.error}`);
  const identity = native.identity(reference.session);
  const faults = [...native.damage, ...identity.problems];

  console.log(`${sessionRef}  ${trace}`);
  console.log(native.overview);
  console.log(`Selectors: --start ${SELECTOR_FORMS[reference.client].start}, --end ${SELECTOR_FORMS[reference.client].end}`);
  if (!index.exists) console.log(`Task ${taskId} has no index yet; no turn is bound.`);
  for (const note of [...native.notes, ...identity.notes]) console.log(`Note: ${note}`);
  if (identity.problems.length === 0) {
    const turns = native.turns(reference.session);
    if (turns.length === 0) console.log('\nNo turn found in this session.');
    turns.forEach((turn, position) => {
      const owner = starts.get(`${sessionRef} ${turn.start.selector}`);
      const label = turn.start.turn_index === undefined ? '' : `  turn_index ${turn.start.turn_index}`;
      console.log(`\n${position + 1}  start ${turn.start.selector}  ${turn.start.native_timestamp ?? 'no timestamp'}${label}  ${owner ? `bound to ${owner}` : 'not bound'}`);
      for (const terminal of turn.terminals) console.log(`   end   ${terminal.selector}  ${terminal.native_timestamp ?? 'no timestamp'}  terminal (${terminal.kind})`);
      if (turn.terminals.length === 0) {
        console.log(`   open: no native terminal record. Last record ${turn.last.selector}  ${turn.last.native_timestamp ?? 'no timestamp'}  (${turn.last.kind}); usable only as the partial end of a failed or cancelled execution`);
      }
    });
  }
  if (faults.length) {
    console.log(`\nProblems (${faults.length}):`);
    for (const fault of faults) console.log(`  ${fault}`);
  }
  return faults.length ? 1 : 0;
}

export function main(argv) {
  try {
    let parsed;
    try {
      parsed = parseArgs({
        args: argv,
        allowPositionals: true,
        options: {json: {type: 'boolean'}, session: {type: 'string'}, trace: {type: 'string'}, help: {type: 'boolean', short: 'h'}},
      });
    } catch (error) {
      throw new UsageError(error.message);
    }
    const {values, positionals} = parsed;
    if (values.help) {
      console.log(HELP);
      return 0;
    }
    if (positionals.length !== 1) throw new UsageError('expected exactly one <task-id>');
    const taskId = positionals[0];
    if (!isToken(taskId)) throw new UsageError(`<task-id> must be lowercase letters and digits, optionally joined by single ".", "_" or "-", at most ${TOKEN_LIMIT} characters`);
    if (values.session !== undefined || values.trace !== undefined) {
      if (values.session === undefined || values.trace === undefined) throw new UsageError('--session and --trace are used together');
      if (values.json) throw new UsageError('--json applies to the task reconstruction, not to a session listing');
      return listCandidates(taskId, values.session, values.trace);
    }
    const report = reconstruct(taskId);
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else printReconstruction(report);
    return report.valid ? 0 : 1;
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`task:trace: ${error.message}\nUsage: npm run task:trace -- <task-id> [--json] | <task-id> --session CLIENT:SESSION --trace PATH. Use --help for details.`);
      return 2;
    }
    console.error(`task:trace: ${error.message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
