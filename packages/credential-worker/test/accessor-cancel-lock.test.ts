import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFileSync, spawnSync} from 'node:child_process';

// LW-2 (A1 T24 below the harness): the unchanged accessor Core sources, compiled
// with a self-contained test driver, run a recovery whose synthetic worker reports
// the verification prompt and waits, then cancel it as the accessor's entry does on
// a termination signal. The driver checks that the profile lock stays held until
// the worker is dead and is free once recover returns cancelled. The accessor exists
// only on macOS; there a missing compiler or signing tool is a failure, not a skip.
const repository = path.resolve(import.meta.dirname, '../../..');
const core = path.join(repository, 'packages/credential-accessor/Sources/Core');
const driver = path.join(repository, 'packages/credential-worker/test/fixtures/accessor-cancel-lock/main.swift');

test('LW-2: the accessor holds the profile lock through a cancelled verification wait until the worker is dead', {skip: process.platform !== 'darwin', timeout: 180000}, t => {
    const scratch = path.join(repository, '.dev', 'credential-worker-tests', 'accessor-cancel-lock-' + randomUUID());
    fs.mkdirSync(scratch, {recursive: true, mode: 0o700});
    try {
        const executable = path.join(scratch, 'accessor-cancel-lock');
        const sources = fs.readdirSync(core).filter(name => name.endsWith('.swift')).sort().map(name => path.join(core, name));
        execFileSync('/usr/bin/xcrun', ['swiftc', '-swift-version', '5', '-suppress-warnings', '-module-name', 'AccessorCancelLock',
            '-module-cache-path', path.join(scratch, 'module-cache'), '-framework', 'Security', ...sources, driver, '-o', executable],
        {stdio: 'pipe', timeout: 150000});
        const run = spawnSync(executable, [path.join(scratch, 'run')], {encoding: 'utf8', timeout: 60000});
        const output = run.stdout ?? '';
        t.diagnostic(output.trim());
        assert.equal(run.error, undefined, 'driver ran');
        assert.equal(run.status, 0, output);
        assert.match(output, /^accessor cancel lock: 26 passed, 0 failed, 0 skipped$/m, output);
    } finally {
        fs.rmSync(scratch, {recursive: true, force: true});
    }
});
