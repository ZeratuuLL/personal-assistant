/** The first pairing of the loaded extension with the signed worker, in the order `pairing.ts` gives.
 *
 * The code that lets the extension accept a worker is made here, just before it is used, and only its
 * digest reaches the disk; so nothing that could be found later starts another pairing. */
import {randomBytes} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {EndpointIdentity} from '../../../browser-extension/src/hotel/connector/pairing.js';
import {pairingCodeDigest, type PairingAuthority} from '../pairing.js';
import {pairingFile, type Exchange, type PairingState} from '../protocol.js';
import {canonical, randomHex, type Pin} from '../sealed.js';
import type {Client} from './client.js';
import type {PairingWorker} from './signed-worker.js';
import {extensionFolder, writePrivate} from './state.js';

/** The public halves of the worker's pin (`pinnedWorker`): itself, and the extension it trusts. */
export interface WorkerPin {local: EndpointIdentity; peer: EndpointIdentity}
/** Each side trusts exactly the other's keys. */
export const pinsAgree = (extension: Pin, worker: WorkerPin): boolean =>
    canonical(extension.local) === canonical(worker.peer) && canonical(extension.peer) === canonical(worker.local);

const authorityMs = 5 * 60_000;
export async function newAuthority(extensionId: string, build: string, now = Date.now()): Promise<{code: string; authority: PairingAuthority}> {
    const code = randomBytes(32).toString('hex');
    return {code, authority: {version: 1, codeDigest: await pairingCodeDigest(code), extensionId, build, expiresAt: now + authorityMs}};
}

type Extension = Pick<Client, 'build' | 'request'>;
export async function extensionPin(extension: Extension, signal: AbortSignal): Promise<Pin | null> {
    return (await extension.request('pair', {message: {kind: 'pairing-state'}}, signal) as PairingState).pin;
}
/** Returns the extension's pin; the caller compares it with the worker's. */
export async function pairExtension(extension: Extension, worker: PairingWorker, extensionId: string, signal: AbortSignal): Promise<Pin> {
    const {code, authority} = await newAuthority(extensionId, extension.build), file = path.join(extensionFolder(), pairingFile);
    const ask = async <K extends 'pairing-offer' | 'pairing-signature' | 'pairing-complete'>(kind: K, message: Exchange['pair']['request']['message']) => {
        const answer = await extension.request('pair', {message}, signal);
        if (answer.kind !== kind) throw new Error('unexpected answer');
        return answer as Extract<typeof answer, {kind: K}>;
    };
    writePrivate(file, JSON.stringify(authority) + '\n');
    try {
        const bootstrapId = randomHex(16), {offer} = await ask('pairing-offer', {kind: 'pairing-begin', bootstrapId, code});
        const theirs = await worker.ask({action: 'begin', installation: 'first-install', authorization: {mode: 'trusted-deliberate-installation', installationId: offer.endpoint.installationId}, bootstrapId});
        const {signature: connectorSignature} = await ask('pairing-signature', {kind: 'pairing-peer', offer: theirs as never});
        const {signature: workerSignature} = await worker.ask({action: 'sign', offer}) as {signature: string};
        const accepted = await worker.ask({action: 'finish', connectorSignature, workerSignature, replacePin: false});
        const {acceptance} = await ask('pairing-complete', {kind: 'pairing-finish', workerSignature});
        if (canonical(accepted) !== canonical(acceptance)) throw new Error('the two sides accepted different pairings');
        const pin = await extensionPin(extension, signal);
        if (!pin) throw new Error('the extension kept no pairing');
        return pin;
    } finally { fs.rmSync(file, {force: true}); }
}
