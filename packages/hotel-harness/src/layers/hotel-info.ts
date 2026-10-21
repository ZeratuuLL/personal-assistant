// Internal hotel-information reader for level 2: not a command, not in SKILL.md.
// Reads a hotel's general-information page text and answers a question about it.
// `method` selects the backend; a new backend is one more case in extractHotelInfo.
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type HotelInfoMethod = 'cli-prompt';
export type HotelInfoSource = {text?: string; capturedAt: string};
export type HotelInfoResult =
  | {status: 'ok'; text: string; capturedAt: string}
  | {status: 'unknown'}
  | {status: 'failed'; reason: string};
export type HotelInfoOptions = {
  question?: string;
  method?: HotelInfoMethod;
  cli?: 'claude' | 'codex';
  env?: NodeJS.ProcessEnv;
};

export const defaultHotelInfoQuestion = 'What are the parking options and fees, and which amenities does this hotel offer (breakfast, pool, gym, pets, resort fee)?';
export const hotelInfoCli: 'claude' | 'codex' = 'claude';

export async function extractHotelInfo(source: HotelInfoSource, options: HotelInfoOptions = {}): Promise<HotelInfoResult> {
  if (!source.text?.trim()) return {status: 'unknown'};
  try {
    switch (options.method ?? 'cli-prompt') {
      case 'cli-prompt': {
        const prompt = `${options.question ?? defaultHotelInfoQuestion}\nAnswer only from the page text below; say what the page does not state.\n\n${source.text}`;
        return {status: 'ok', text: await runCli(options.cli ?? hotelInfoCli, prompt, options.env), capturedAt: source.capturedAt};
      }
    }
  } catch (error) {
    return {status: 'failed', reason: error instanceof Error ? error.message : String(error)};
  }
}

async function runCli(cli: 'claude' | 'codex', prompt: string, env?: NodeJS.ProcessEnv): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-info-'));
  const outFile = path.join(dir, 'answer.txt');
  const args = cli === 'claude'
    ? ['-p', '--output-format', 'text', '--no-session-persistence']
    : ['exec', '--ephemeral', '--skip-git-repo-check', '-o', outFile];
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn(cli, args, {env: env ?? process.env, stdio: ['pipe', 'pipe', 'pipe']});
      let out = '', err = '';
      child.stdout.on('data', chunk => { out += chunk; });
      child.stderr.on('data', chunk => { err += chunk; });
      child.on('error', reject);
      child.on('close', code => code === 0 ? resolve(out) : reject(new Error(`${cli} exited ${code}: ${err.trim().slice(0, 300)}`)));
      child.stdin.on('error', () => {});
      child.stdin.end(prompt);
    });
    const text = (cli === 'codex' ? fs.readFileSync(outFile, 'utf8') : stdout).trim();
    if (!text) throw new Error(`${cli} returned no text`);
    return text;
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
}
