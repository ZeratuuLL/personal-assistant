import dgram from 'node:dgram';

/** A free port number whose eight successors (ordinary connector slots) stay in range. */
export async function freePort(): Promise<number> {
    for (;;) {
        const socket = dgram.createSocket('udp4');
        await new Promise<void>(resolve => socket.bind({address: '127.0.0.1', port: 0}, resolve));
        const {port} = socket.address();
        await new Promise<void>(resolve => socket.close(() => resolve()));
        if (port <= 65000) return port;
    }
}
