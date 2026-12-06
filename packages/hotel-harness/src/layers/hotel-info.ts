// Internal hotel-information reader for level 2: not a command, not in SKILL.md.
// Reads a hotel's general-information page text and answers a question about it.
// `method` selects the backend; a new backend is one more case in extractHotelInfo.
import {spawn} from 'node:child_process';

export type HotelInfoMethod = 'cli-prompt';
export type HotelInfoSource = {text?: string; capturedAt: string};
/** Why an extraction gave no text: a fixed line each, safe to return with the hotel. Never the
 * extractor's own output, an exception text or a path. */
export const hotelInfoFailures = {
  timeout: 'the extraction timed out',
  unavailable: 'the extractor is not available on this device',
  empty: 'the extractor returned no text',
  unknown: 'The tool encountered an unknown type of error.',
} as const;
export type HotelInfoFailure = typeof hotelInfoFailures[keyof typeof hotelInfoFailures];
export type HotelInfoResult =
  | {status: 'ok'; text: string; capturedAt: string}
  | {status: 'unknown'}
  | {status: 'failed'; reason: string};  // from `extractHotelInfo`, always one of `hotelInfoFailures`
/** Internal options. The limits are seams for tests, not task parameters. */
export type HotelInfoOptions = {
  question?: string;
  method?: HotelInfoMethod;
  env?: NodeJS.ProcessEnv;
  /** Time the extractor may run from its start (default `hotelInfoLimitMs`). */
  limitMs?: number;
  /** After the limit: time to exit on the termination request before it is killed, and then time
   * for the kill to be observed (default `hotelInfoCleanupMs` each). */
  cleanupMs?: number;
  /** Receives the private diagnostic line of a failure (default: stderr). */
  diagnostic?: (line: string) => void;
};

export const defaultHotelInfoQuestion = 'What are the parking options and fees, and which amenities does this hotel offer (breakfast, pool, gym, pets, resort fee)?';
/** One extraction may run this long from the start of its child process. */
export const hotelInfoLimitMs = 300_000;
/** Each of the two cleanup phases after the limit: ask to terminate, then kill. */
export const hotelInfoCleanupMs = 5_000;

// The page text is untrusted, so the prompt runs as text only: no tools, no MCP servers, and no
// CLAUDE.md, skills, plugins or hooks. The CLI keeps its existing sign-in (not the API-key-only --bare).
export const hotelInfoClaudeArgs = ['-p', '--model', 'sonnet', '--output-format', 'text', '--no-session-persistence',
  '--tools', '', '--strict-mcp-config', '--safe-mode'];

/** Never throws. A failure returns one of the fixed `hotelInfoFailures` lines; what the extractor
 * itself said goes only to the private diagnostic line. */
export async function extractHotelInfo(source: HotelInfoSource, options: HotelInfoOptions = {}): Promise<HotelInfoResult> {
  if (!source.text?.trim()) return {status: 'unknown'};
  const diagnostic = options.diagnostic ?? (line => console.error(line));
  try {
    switch (options.method ?? 'cli-prompt') {
      case 'cli-prompt': {
        const prompt = `${options.question ?? defaultHotelInfoQuestion}\nAnswer only from the page text below; say what the page does not state.\n\n${source.text}`;
        const ended = await runClaude(prompt, options);
        if (ended.kind === 'ok') return {status: 'ok', text: ended.text, capturedAt: source.capturedAt};
        try { diagnostic(`hotel-info: extraction ${ended.kind}${ended.detail ? ': ' + ended.detail : ''}`); } catch { /* diagnostics only */ }
        return {status: 'failed', reason: hotelInfoFailures[ended.kind]};
      }
    }
  } catch (error) {
    try { diagnostic(`hotel-info: extraction unknown: ${error instanceof Error ? error.message : String(error)}`); } catch { /* diagnostics only */ }
    return {status: 'failed', reason: hotelInfoFailures.unknown};
  }
}

type Ended = {kind: 'ok'; text: string} | {kind: keyof typeof hotelInfoFailures; detail?: string};
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim().slice(-300);

/** Runs the extractor once and always returns: its text; or, at the limit, `timeout` after the
 * child was asked to terminate, killed if it did not, and its late output discarded. */
function runClaude(prompt: string, options: HotelInfoOptions): Promise<Ended> {
  const limitMs = options.limitMs ?? hotelInfoLimitMs, cleanupMs = options.cleanupMs ?? hotelInfoCleanupMs;
  return new Promise<Ended>(resolve => {
    const child = spawn('claude', hotelInfoClaudeArgs, {env: options.env ?? process.env, stdio: ['pipe', 'pipe', 'pipe']});
    let out = '', err = '', timedOut = false, settled = false;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const finish = (ended: Ended) => {
      if (settled) return;
      settled = true;
      for (const timer of timers) clearTimeout(timer);
      // Nothing more is read, and a child that could not be ended no longer holds this process.
      child.stdout.destroy(); child.stderr.destroy(); child.stdin.destroy(); child.unref();
      resolve(ended);
    };
    const signal = (name: NodeJS.Signals) => { try { child.kill(name); } catch { /* already gone */ } };
    timers.push(setTimeout(() => {
      timedOut = true;
      signal('SIGTERM');
      timers.push(setTimeout(() => {
        signal('SIGKILL');
        // The terminal return does not depend on the kill being observed.
        timers.push(setTimeout(() => finish({kind: 'timeout', detail: 'the child did not exit after being killed'}), cleanupMs));
      }, cleanupMs));
    }, limitMs));
    child.stdout.on('data', chunk => { if (!timedOut) out += chunk; });
    child.stderr.on('data', chunk => { if (!timedOut) err += chunk; });
    child.stdout.on('error', () => {}); child.stderr.on('error', () => {}); child.stdin.on('error', () => {});
    child.on('error', error => finish((error as NodeJS.ErrnoException).code === 'ENOENT' ? {kind: 'unavailable'} : {kind: 'unknown', detail: oneLine(error.message)}));
    // After the limit the child's exit ends the wait: a surviving grandchild may hold the pipes open.
    child.on('exit', () => { if (timedOut) finish({kind: 'timeout'}); });
    child.on('close', (code, ended) => {
      if (timedOut) return finish({kind: 'timeout'});
      if (code !== 0) return finish({kind: 'unknown', detail: `exit ${code ?? ended}: ${oneLine(err)}`});
      const text = out.trim();
      finish(text ? {kind: 'ok', text} : {kind: 'empty'});
    });
    child.stdin.end(prompt);
  });
}
