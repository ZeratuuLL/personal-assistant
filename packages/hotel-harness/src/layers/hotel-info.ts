// Internal hotel-information reader for level 2: not a command, not in SKILL.md.
// Reads a hotel's general-information page text and answers a question about it.
// `method` selects the backend; a new backend is one more case in extractHotelInfo.
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {elapsedSince, hotelTrace} from '../connector/trace.js';

export type HotelInfoMethod = 'cli-prompt';
export type HotelInfoSource = {text?: string; capturedAt: string};
/** Why an extraction gave no text: a fixed line each. Never the extractor's own output, an exception
 * text or a path; those go to stderr only. */
export const hotelInfoFailures = {
  timeout: 'the extraction timed out',
  unavailable: 'the extractor is not available on this device',
  empty: 'the extractor returned no text',
  unknown: 'The tool encountered an unknown type of error.',
} as const;
export type HotelInfoResult =
  | {status: 'ok'; text: string; capturedAt: string}
  | {status: 'unknown'}
  | {status: 'failed'; reason: string};
export type HotelInfoOptions = {
  question?: string;
  method?: HotelInfoMethod;
  env?: NodeJS.ProcessEnv;
  /** Test seam, not a task parameter: time the extractor may run (default `hotelInfoLimitMs`). */
  limitMs?: number;
};

export const defaultHotelInfoQuestion = 'What are the parking options and fees, and which amenities does this hotel offer (breakfast, pool, gym, pets, resort fee)?';
/** One extraction may run this long from the start of its child process, which is then killed. */
export const hotelInfoLimitMs = 300_000;

// The page text is untrusted, so the prompt runs as text only: no tools, no MCP servers, and no
// CLAUDE.md, skills, plugins or hooks. The CLI keeps its existing sign-in (not the API-key-only --bare).
export const hotelInfoClaudeArgs = ['-p', '--model', 'sonnet', '--output-format', 'text', '--no-session-persistence',
  '--tools', '', '--strict-mcp-config', '--safe-mode'];

/** Validation only (domain_api/shadow.py): in a shadow run, the visible and the hidden call each keep the
 * whole page text in the run's private folder, to compare what was read. Never changes the call. */
export function keepPageText(text: string): void {
  const {PA_SHADOW_RUN: folder, PA_TRACE_ID: call} = process.env;
  if (!folder || !call) return;
  try { fs.appendFileSync(path.join(folder, `${call}-page-text.jsonl`), JSON.stringify({text}) + '\n', {mode: 0o600}); }
  catch { /* diagnostics only */ }
}

export async function extractHotelInfo(source: HotelInfoSource, options: HotelInfoOptions = {}): Promise<HotelInfoResult> {
  if (!source.text?.trim()) return {status: 'unknown'};
  keepPageText(source.text);
  switch (options.method ?? 'cli-prompt') {
    case 'cli-prompt': {
      const prompt = `${options.question ?? defaultHotelInfoQuestion}\nAnswer only from the page text below; say what the page does not state.\n\n${source.text}`;
      // The page text's digest and the time its extraction took: two reads of one page can be compared by
      // what was read, not by how the model worded it.
      const page = `sha256.${createHash('sha256').update(source.text).digest('hex').slice(0, 32)}`, started = performance.now();
      hotelTrace({stage: 'read', step: 'hotel-info', phase: 'start', cause: page, counts: {chars: source.text.length}});
      const ended = await runClaude(prompt, options);
      hotelTrace({stage: 'read', step: 'hotel-info', phase: 'end', cause: page, outcome: 'text' in ended ? 'completed' : ended.kind === 'timeout' ? 'timeout' : 'failed', dur: elapsedSince(started)});
      if ('text' in ended) return {status: 'ok', text: ended.text, capturedAt: source.capturedAt};
      console.error(`hotel-info: extraction ${ended.kind}${ended.detail ? ': ' + ended.detail : ''}`);
      return {status: 'failed', reason: hotelInfoFailures[ended.kind]};
    }
  }
}

type Ended = {text: string} | {kind: keyof typeof hotelInfoFailures; detail?: string};

/** Runs the extractor once and always resolves. At the limit Node kills the child; its late output is discarded. */
function runClaude(prompt: string, options: HotelInfoOptions): Promise<Ended> {
  return new Promise<Ended>(resolve => {
    const child = spawn('claude', hotelInfoClaudeArgs, {env: options.env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'],
      timeout: options.limitMs ?? hotelInfoLimitMs, killSignal: 'SIGKILL'});
    let out = '', err = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    child.on('error', error => resolve((error as NodeJS.ErrnoException).code === 'ENOENT' ? {kind: 'unavailable'} : {kind: 'unknown', detail: error.message}));
    // A killed child ends the wait at once: a surviving grandchild may still hold the pipes open.
    child.on('exit', (_code, signal) => { if (signal === 'SIGKILL') { child.stdout.destroy(); child.stderr.destroy(); resolve({kind: 'timeout'}); } });
    child.on('close', code => {
      if (code !== 0) return resolve({kind: 'unknown', detail: `exit ${code}: ${err.trim().slice(-300)}`});
      resolve(out.trim() ? {text: out.trim()} : {kind: 'empty'});
    });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
  });
}
