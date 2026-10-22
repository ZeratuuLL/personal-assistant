// Internal hotel-information reader for level 2: not a command, not in SKILL.md.
// Reads a hotel's general-information page text and answers a question about it.
// `method` selects the backend; a new backend is one more case in extractHotelInfo.
import {spawn} from 'node:child_process';

export type HotelInfoMethod = 'cli-prompt';
export type HotelInfoSource = {text?: string; capturedAt: string};
export type HotelInfoResult =
  | {status: 'ok'; text: string; capturedAt: string}
  | {status: 'unknown'}
  | {status: 'failed'; reason: string};
export type HotelInfoOptions = {
  question?: string;
  method?: HotelInfoMethod;
  env?: NodeJS.ProcessEnv;
};

export const defaultHotelInfoQuestion = 'What are the parking options and fees, and which amenities does this hotel offer (breakfast, pool, gym, pets, resort fee)?';

// The page text is untrusted, so the prompt runs as text only: no tools, no MCP servers, and no
// CLAUDE.md, skills, plugins or hooks. The CLI keeps its existing sign-in (not the API-key-only --bare).
export const hotelInfoClaudeArgs = ['-p', '--model', 'sonnet', '--output-format', 'text', '--no-session-persistence',
  '--tools', '', '--strict-mcp-config', '--safe-mode'];

export async function extractHotelInfo(source: HotelInfoSource, options: HotelInfoOptions = {}): Promise<HotelInfoResult> {
  if (!source.text?.trim()) return {status: 'unknown'};
  try {
    switch (options.method ?? 'cli-prompt') {
      case 'cli-prompt': {
        const prompt = `${options.question ?? defaultHotelInfoQuestion}\nAnswer only from the page text below; say what the page does not state.\n\n${source.text}`;
        return {status: 'ok', text: await runClaude(prompt, options.env), capturedAt: source.capturedAt};
      }
    }
  } catch (error) {
    return {status: 'failed', reason: error instanceof Error ? error.message : String(error)};
  }
}

async function runClaude(prompt: string, env?: NodeJS.ProcessEnv): Promise<string> {
  const stdout = await new Promise<string>((resolve, reject) => {
    const child = spawn('claude', hotelInfoClaudeArgs, {env: env ?? process.env, stdio: ['pipe', 'pipe', 'pipe']});
    let out = '', err = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(out) : reject(new Error(`claude exited ${code}: ${err.trim().slice(-300)}`)));
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
  });
  const text = stdout.trim();
  if (!text) throw new Error('claude returned no text');
  return text;
}
