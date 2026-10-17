import {spawn} from 'node:child_process';
import dgram from 'node:dgram';
import {once} from 'node:events';

/** A free UDP and TCP port number whose eight successors (ordinary connector slots) stay in range. */
export async function freePort(): Promise<number> {
    for (;;) {
        const socket = dgram.createSocket('udp4');
        await new Promise<void>(resolve => socket.bind({address: '127.0.0.1', port: 0}, resolve));
        const {port} = socket.address();
        await new Promise<void>(resolve => socket.close(() => resolve()));
        if (port <= 65000) return port;
    }
}
/** Whether this process can exclusively bind the endpoint's UDP number right now. */
export async function endpointFree(port: number): Promise<boolean> {
    const socket = dgram.createSocket({type: 'udp4', reuseAddr: false});
    try {
        await new Promise<void>((resolve, reject) => {socket.once('error', reject); socket.bind({address: '127.0.0.1', port, exclusive: true}, resolve);});
        return true;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') return false;
        throw error;
    } finally {await new Promise<void>(resolve => {try {socket.close(() => resolve());} catch {resolve();}});}
}
const holderScript = `
const dgram = require('node:dgram');
const socket = dgram.createSocket({type: 'udp4', reuseAddr: false});
socket.once('error', error => { process.stdout.write('error:' + error.code + '\\n'); process.exit(0); });
socket.bind({address: '127.0.0.1', port: Number(process.argv[1]), exclusive: true}, () => process.stdout.write('held\\n'));
process.stdin.on('data', () => socket.close(() => process.stdout.write('released\\n')));
process.stdin.on('end', () => process.exit(0));
`;
/** An independent process that tries to hold the UDP endpoint until `release()`, as another
 * harness process's admitted delivery would. `state` is 'held' or the bind error code. */
export async function processHolder(port: number) {
    const child = spawn(process.execPath, ['-e', holderScript, String(port)], {stdio: ['pipe', 'pipe', 'inherit']});
    let buffer = '';
    const lines: string[] = [];
    const waiters: (() => void)[] = [];
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        buffer += chunk;
        for (let i; (i = buffer.indexOf('\n')) >= 0;) {lines.push(buffer.slice(0, i)); buffer = buffer.slice(i + 1); waiters.splice(0).forEach(w => w());}
    });
    const line = async (index: number) => {while (lines.length <= index) await new Promise<void>(resolve => waiters.push(resolve)); return lines[index]!;};
    const state = await line(0);
    return {
        state: state === 'held' ? 'held' : state.slice('error:'.length),
        async release() {if (state === 'held') {child.stdin.write('x'); await line(1);} child.stdin.end(); if (child.exitCode === null) await once(child, 'exit');},
    };
}
