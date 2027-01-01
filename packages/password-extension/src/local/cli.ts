import {sources, type Source} from '../protocol.js';
import {install, pair, SetupError, status, switchOff, switchOn} from './install.js';

const usage = `usage: bin/password-extension install | pair | status | on SITE | off SITE\nSITE: ${sources.join(', ')}`;
const stop = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stop.abort());

async function run([command, site, ...more]: string[]): Promise<string> {
    if (!more.length && (command === 'on' || command === 'off') && (sources as (string | undefined)[]).includes(site))
        return command === 'on' ? switchOn(site as Source, stop.signal) : switchOff(site as Source);
    if (site === undefined) {
        if (command === 'install') return install(await (await import('../../build.mjs')).buildExtension(), stop.signal);
        if (command === 'pair') { console.log('Waiting for the extension in Chrome...'); return pair(stop.signal); }
        if (command === 'status') return status(stop.signal);
    }
    throw new SetupError(usage);
}
try { console.log(await run(process.argv.slice(2))); }
catch (error) {
    // The text of a JSON error quotes the file it could not read.
    const {code, message} = error as {code?: unknown; message: string};
    console.error(error instanceof SetupError ? message : `Failed: ${typeof code === 'string' ? code : error instanceof SyntaxError ? 'invalid file' : message}`);
    process.exitCode = 1;
}
