// Node test setup (`npm test` imports it): request traces written by tests go to a test
// home under the application folder, never into the real `runs/trace`, and that home
// is removed when the run that created it exits. Mirrors tests/__init__.py for Python.
// Test files inherit the variable, so only the top-level runner creates and removes it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (!process.env.PA_TRACE_HOME) {
    const home = path.join(os.homedir(), 'Library', 'Application Support', 'Personal Assistant', 'test-homes',
        `node-tests-${process.pid}`);
    process.env.PA_TRACE_HOME = path.join(home, 'traces');
    process.on('exit', () => fs.rmSync(home, {recursive: true, force: true}));
}
