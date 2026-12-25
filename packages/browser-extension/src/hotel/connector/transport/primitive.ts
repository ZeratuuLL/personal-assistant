/** The connector's `primitive` method (g0-contract.md section 2, "How the transports expose it"):
 * browser-primitives v1 frames carried on an authenticated ordinary listener. Provider-neutral:
 * this module moves policy envelopes, command frames, replies and pushed events, and decides
 * nothing about any page.
 *
 * Frames on the connector socket, after the mutual HMAC handshake:
 * - client to connector: `{type: 'primitive-policy', envelope}` once, then `{type: 'primitive-command', frame}`;
 * - connector to client: `{type: 'primitive-policy-result', accepted, code?}`, `{type: 'primitive-reply', frame}`
 *   and pushed `{type: 'primitive-push', push}`, where `push` is `{type: 'event' | 'admission', event}`.
 *
 * One listener is one lane: its source is the slot's reserved source (wire.ts `slotSource`), its
 * authenticated session is minted only after the handshake, and it accepts exactly one policy for
 * that source. Its executor is its own: a stall, hung injection or disconnect there affects no
 * other listener, and closing the listener disposes it. */
import {acceptPolicy, type VerifiedPolicy} from '../../../primitives/policy.js';
import {connectorSession, type AuthenticatedSession} from '../../../primitives/handshake.js';
import {observerFinalizeCapability, parseCommand, primitiveCapability, primitiveV12Capability, type CommandFrame, type ExtensionAdmissionEvent, type PrimitiveEvent, type ReplyFrame} from '../../../primitives/wire.js';
import {ConnectorError, type ConnectorSite} from './wire.js';
import type {PreparedFill} from '../credentials/prepared.js';

export {observerFinalizeCapability, primitiveCapability, primitiveV12Capability};
export type PrimitivePush = {type: 'event'; event: PrimitiveEvent} | {type: 'admission'; event: ExtensionAdmissionEvent};
/** One lane's executor: G0's `createPrimitiveExecutor` behind the composition's adapter. */
export interface PrimitiveLane {handle(frame: CommandFrame): Promise<ReplyFrame>; dispose(): void}
/** Supplied by the composition. `hostPermissions` is the manifest's outer bound for policy acceptance. */
export interface PrimitiveService {
    hostPermissions: readonly string[];
    open(options: {policy: VerifiedPolicy; session: AuthenticatedSession; emit(push: PrimitivePush): void}): PrimitiveLane;
    /** The prepared credential fill of the lane that holds a grant of `source` (K's channel, credentials/channel.ts). */
    fill?(source: ConnectorSite): PreparedFill;
}
export const isPrimitiveFrame = (value: unknown): value is {type: 'primitive-policy' | 'primitive-command'} =>
    typeof value === 'object' && value !== null && ((value as {type?: unknown}).type === 'primitive-policy' || (value as {type?: unknown}).type === 'primitive-command');
const refusal = (frame: CommandFrame, code: 'policy-invalid' | 'internal-error'): ReplyFrame =>
    ({v: 1, id: frame.id, command: frame.command, ok: false, error: {code, effect: 'none'}, meta: {queuedMs: 0, execMs: 0, effect: 'none', bytes: 0, policyDigest: ''}});

/** The primitive side of one authenticated ordinary listener. */
export class PrimitivePeer {
    private lane?: PrimitiveLane;
    private bound = false;
    private disposed = false;
    constructor(private readonly service: PrimitiveService | undefined,
        private readonly binding: {installation: string; epoch: string; session: string; source: ConnectorSite},
        private readonly push: (frame: {type: 'primitive-push'; push: PrimitivePush}) => void) {}
    async handle(value: {type: 'primitive-policy' | 'primitive-command'} & Record<string, unknown>): Promise<unknown> {
        if (value.type === 'primitive-policy') {
            if (Object.keys(value).length !== 2) throw new ConnectorError('invalid-input');
            // One policy per listener: a second delivery (substitution) is refused and the first stays.
            if (this.bound || !this.service) return {type: 'primitive-policy-result', accepted: false, code: 'policy-invalid'};
            this.bound = true;
            const session = connectorSession({installation: this.binding.installation, epoch: this.binding.epoch, session: this.binding.session, lane: this.binding.source});
            const accepted = await acceptPolicy({session, envelope: value.envelope, hostPermissions: this.service.hostPermissions});
            if (!accepted.ok) return {type: 'primitive-policy-result', accepted: false, code: accepted.code};
            if (this.disposed) return {type: 'primitive-policy-result', accepted: false, code: 'policy-invalid'};
            try { this.lane = this.service.open({policy: accepted.policy, session, emit: push => { if (!this.disposed) this.push({type: 'primitive-push', push}); }}); }
            catch { return {type: 'primitive-policy-result', accepted: false, code: 'policy-invalid'}; }
            return {type: 'primitive-policy-result', accepted: true};
        }
        const frame = Object.keys(value).length === 2 ? parseCommand(value.frame) : undefined;
        if (!frame) throw new ConnectorError('invalid-input');
        if (!this.lane) return {type: 'primitive-reply', frame: refusal(frame, 'policy-invalid')};
        let reply: ReplyFrame;
        try { reply = await this.lane.handle(frame); } catch { reply = refusal(frame, 'internal-error'); }
        return {type: 'primitive-reply', frame: reply};
    }
    /** The listener closed: only this lane's executor ends, closing only its own tabs. */
    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        try { this.lane?.dispose(); } catch { /* the listener is gone either way */ }
    }
}
