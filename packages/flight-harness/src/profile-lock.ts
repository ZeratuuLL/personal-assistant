import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { projectRoot } from './config.js';
import { FlightError } from './errors.js';

// The existing uv environment supplies Python's OS lock; no native npm addon,
// daemon, password access, or timeout-based eviction of an active owner.
const localUv = path.join(os.homedir(), '.local', 'bin', 'uv');
export async function withProfileLock<T>(root: string, source: string, name: string,
  work: (assertHeld: () => void) => Promise<T>): Promise<T> {
  const directory = path.join(root, '.locks', source);
  for (const item of [root, path.join(root, '.locks'), directory]) {
    const stat = fs.lstatSync(item, {throwIfNoEntry: false});
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw new FlightError('INVALID_INPUT');
    fs.mkdirSync(item, {recursive: true, mode: 0o700});
    fs.chmodSync(item, 0o700);
  }
  const child = spawn(fs.existsSync(localUv) ? localUv : 'uv',
    ['run', '--no-sync', 'python', path.join(projectRoot, 'packages/flight-harness/scripts/profile_lock.py'),
      path.join(directory, name + '.lock'), String(process.pid)],
    {cwd: projectRoot, stdio: ['pipe', 'pipe', 'ignore']});
  child.stdin.on('error', () => {});
  let exited = false;
  let lost = false;
  const finished = new Promise<void>(resolve => {
    child.once('error', () => { exited = true; resolve(); });
    child.once('exit', () => { exited = true; lost = true; resolve(); });
  });
  // Nested lock users must fence a known owner loss before committing their write,
  // rather than discovering it only when the outer callback eventually returns.
  const assertHeld = () => {
    if (exited || lost) throw new FlightError('UNEXPECTED_RESPONSE');
  };
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new FlightError('UNEXPECTED_RESPONSE')), 15_000);
      let output = '';
      const done = (error?: FlightError) => {
        clearTimeout(timer);
        child.stdout.off('data', read);
        error ? reject(error) : resolve();
      };
      const read = (chunk: Buffer) => {
        output += chunk.toString();
        if (output.includes('\n')) done(output.trim() === 'LOCKED' ? undefined :
          new FlightError(output.trim() === 'BUSY' ? 'PROFILE_BUSY' : 'UNEXPECTED_RESPONSE'));
        else if (output.length > 64) done(new FlightError('UNEXPECTED_RESPONSE'));
      };
      child.stdout.on('data', read);
      void finished.then(() => done(new FlightError('UNEXPECTED_RESPONSE')));
    });
    assertHeld();
    const value = await work(assertHeld);
    assertHeld();
    return value;
  } finally {
    if (!exited) child.stdin.end();
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    await finished;
    clearTimeout(timer);
  }
}
