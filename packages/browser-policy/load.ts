/** The reviewed loader boundary (g0-contract.md section 4). Only this module reads
 * `sources/<source>.json`; F1 and H1 obtain clients through `openPrimitiveClient`, which loads the
 * lane's policy itself, so provider code can never supply or substitute policy. The UX-0 audit
 * (X1) fails if a provider directory imports this module or the policy files. */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {policyDigest, validSourcePolicy, validSourceId, type PolicyEnvelope, type SourceId} from './schema.js';
import {createPrimitiveClient, type PrimitiveClient, type PrimitiveTransport, type TraceHooks} from '../browser-extension/src/primitives/client.js';
import {trace, traceRelayed} from '../domain_api/request-trace.js';

export const policyDirectory = path.join(path.dirname(fileURLToPath(import.meta.url)), 'sources');
const maxPolicyBytes = 64 * 1024;

export class PolicyError extends Error { constructor(readonly code: 'policy-invalid') { super(code); } }

/** Reads, validates and digests one source's policy. Never widens or repairs a file. */
export async function loadSourcePolicy(source: SourceId, directory = policyDirectory): Promise<PolicyEnvelope> {
    if (!validSourceId(source)) throw new PolicyError('policy-invalid');
    const file = path.join(directory, source + '.json');
    let value: unknown;
    try {
        const text = fs.readFileSync(file, 'utf8');
        if (Buffer.byteLength(text) > maxPolicyBytes) throw new PolicyError('policy-invalid');
        value = JSON.parse(text);
    } catch { throw new PolicyError('policy-invalid'); }
    if (!validSourcePolicy(value) || value.source !== source) throw new PolicyError('policy-invalid');
    return {type: 'policy', source, policy: value, digest: await policyDigest(value)};
}

const requestTrace: TraceHooks = {trace, relayed: traceRelayed};
/** The one way a transport owner (F1, H1) obtains a client for a lane. */
export async function openPrimitiveClient(transport: PrimitiveTransport, options: {source: SourceId; operation: string; trace?: TraceHooks}): Promise<PrimitiveClient> {
    return createPrimitiveClient(transport, {source: options.source, operation: options.operation, policy: await loadSourcePolicy(options.source), trace: options.trace ?? requestTrace});
}
