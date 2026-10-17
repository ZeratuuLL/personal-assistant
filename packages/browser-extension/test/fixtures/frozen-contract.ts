// 2.7.1 compatibility: the frozen pre-2.7.1 contract (4068c26), bundled in memory against
// today's registry modules, so tests can check what an older strict reader accepts.
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {buildSync} from 'esbuild';
import type * as Contract from '../../src/hotel/connector/contract.js';

export async function frozenBaseContract(): Promise<typeof Contract> {
    const repository = path.resolve(import.meta.dirname, '../../../..'), directory = path.resolve(import.meta.dirname, '../../src/hotel/connector');
    const source = execFileSync('git', ['show', '4068c26:packages/browser-extension/src/hotel/connector/contract.ts'], {cwd: repository, encoding: 'utf8'});
    if (/refusalDiagnostic/.test(source)) throw new Error('not the pre-2.7.1 contract');
    const bundled = buildSync({stdin: {contents: source, resolveDir: directory, sourcefile: 'contract-4068c26.ts', loader: 'ts'}, bundle: true, format: 'esm', platform: 'node', write: false}).outputFiles[0]!.text;
    return await import('data:text/javascript;base64,' + Buffer.from(bundled).toString('base64')) as typeof Contract;
}
