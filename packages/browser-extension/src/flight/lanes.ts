// The extension side of the flight lanes (flight-transport/src/lane-wire.ts): one
// socket per airline on its configured port, each with its own authenticated session,
// policy, primitive executor, reconnect state and drain state. Lanes share no gate,
// queue or counter with one another or with the base-port connection, so one lane's
// operation, stall or disconnect never delays another lane.
import type {ChromeApi} from '../chrome/api.js';
import {limits, utf8Bytes} from '../../../flight-transport/src/frame.js';
import {flightLaneCapabilities, flightLaneVersion, laneCredentialBytes, laneCredentialCapability, laneCredentialCode, laneCredentialId, laneFrameType, laneMaxReplyBytes,
  type LaneAdmissionFrame, type LaneCredentialReply, type LaneEventFrame} from '../../../flight-transport/src/lane-wire.js';
import {flightHello, verifyFlightServer, type AuthenticatedSession, type FlightHello} from '../primitives/handshake.js';
import {acceptPolicy, type VerifiedPolicy} from '../primitives/policy.js';
import type {ExtensionAdmissionEvent, PrimitiveEvent} from '../primitives/wire.js';
import type {FillRequest, FillResult} from '../primitives/credential.js';
import {flightLaneUrl, type ReceivedFlightLanes} from './lanes-config.js';
import type {SourceId} from '../primitives/source-origins.js';

/** One lane's primitive executor (G0 `createPrimitiveExecutor`): it answers every command
 * frame with a reply frame within `maxReplyBytes`, and `dispose` closes only its own tabs.
 * `fillPrepared` consumes one prepared credential target set of this executor's grants. */
export interface LaneExecutor {handle(frame: unknown): Promise<unknown>; fillPrepared?(request: FillRequest): Promise<FillResult>; dispose(): Promise<void>}
/** K's PreparedCredentialChannel (credentials/prepared.ts), typed structurally: it answers one
 * relayed worker frame for the lane it names. The lane passes its own source, never the frame's. */
export interface LaneCredentialHandler {handle(frame: unknown, lane: {source: SourceId; fill(request: FillRequest): Promise<FillResult>}): Promise<unknown>}
export type LaneExecutorFactory = (options: {
  chrome: ChromeApi; policy: VerifiedPolicy; session: AuthenticatedSession; maxReplyBytes: number;
  emit(frame: {type: 'event'; event: PrimitiveEvent} | {type: 'admission'; event: ExtensionAdmissionEvent}): void;
}) => LaneExecutor;
export interface FlightLanesOptions {
  api: ChromeApi; token: string; config: ReceivedFlightLanes; executor: LaneExecutorFactory;
  openSocket(url: string): WebSocket; hostPermissions(): readonly string[]; epoch: string;
  /** With a handler the lanes advertise `prepared-credentials.v1` and relay `credential` frames to it. */
  credentials?: LaneCredentialHandler;
}
const credentialCode = (error: unknown) => { const code = (error as {code?: unknown} | null)?.code; return laneCredentialCode(code) ? code : 'credential-refused'; };
interface Lane {source: SourceId; port: number; socket?: WebSocket; fastReconnect: number; drained: Promise<void>; draining: number; redial?: ReturnType<typeof setTimeout>}
/** After a lane's executor closed, the lane redials every 500 ms for its next 10 closes (the drain window). */
const fastRedialMs = 500;
/** A dial that never opened (the harness is not listening yet) is redialled after 1 s, as the hotel
 * transport retries its slots (hotel/connector/transport/worker.ts). Loopback only: a refused dial
 * reaches no provider. The 30 s wake alarm stays the fallback for everything else. */
const idleRedialMs = 1000;

export function startFlightLanes(options: FlightLanesOptions): {connect(): void} {
  const {api, token} = options;
  const lanes = (Object.keys(options.config.lanes) as SourceId[]).map((source): Lane => ({source, port: options.config.lanes[source]!, fastReconnect: 0, drained: Promise.resolve(), draining: 0}));
  const within = (data: unknown, bytes: number): data is string => typeof data === 'string' && data.length <= bytes && utf8Bytes(data) <= bytes;

  /** A lane has at most one pending redial: only its socket close schedules one, and `connect`
   * opens no socket while one is pending. */
  function redial(lane: Lane, ms: number): void {
    lane.redial = setTimeout(() => { lane.redial = undefined; connect(lane); }, ms);
  }
  function connect(lane: Lane): void {
    // A pending redial dials this lane itself; an alarm wake adds no second timer or socket.
    if (lane.redial !== undefined) return;
    if (lane.socket && (lane.socket.readyState === WebSocket.CONNECTING || lane.socket.readyState === WebSocket.OPEN)) return;
    const current = options.openSocket(flightLaneUrl(lane.port)); lane.socket = current;
    const open = () => lane.socket === current && current.readyState === WebSocket.OPEN;
    const send = (frame: object) => { if (open()) current.send(JSON.stringify(frame)); };
    let hello: FlightHello | undefined, session: AuthenticatedSession | undefined, verifying = false, policyOffered = false;
    let executor: LaneExecutor | undefined, heartbeat: ReturnType<typeof setInterval> | undefined, credentialBusy = false, opened = false;
    current.onopen = () => {
      opened = true;
      hello = flightHello(flightLaneVersion, options.credentials ? [...flightLaneCapabilities, laneCredentialCapability] : flightLaneCapabilities, lane.source); send(hello);
      heartbeat = setInterval(() => send({type: 'ping'}), 20000);
    };
    current.onerror = () => {};
    current.onclose = () => {
      if (lane.socket !== current) return;
      clearInterval(heartbeat); lane.socket = undefined;
      // The next connection on this lane accepts no policy until this one's tabs have closed.
      if (executor) {
        const closing = executor; executor = undefined; lane.fastReconnect = 10; lane.draining++;
        lane.drained = Promise.all([lane.drained, closing.dispose().catch(() => {})]).then(() => { lane.draining--; });
      }
      // A dial that opened but closed before the server proved itself (a refused proof, a malformed
      // frame, or no proof at all) is redialled only by the alarm, in the drain window too, so a
      // foreign listener on a lane port is not sent a hello every 500 ms or every second.
      if (opened && !session) return;
      // One redial at most: fast in the drain window, otherwise only for a dial that never opened.
      // A proven connection that ended without a policy outside the drain window waits for the alarm.
      if (lane.fastReconnect > 0) { lane.fastReconnect--; redial(lane, fastRedialMs); }
      else if (!opened) redial(lane, idleRedialMs);
    };
    current.onmessage = async event => {
      if (!open()) return;
      if (!within(event.data, session ? limits.frameBytes : limits.handshakeFrameBytes)) { current.close(); return; }
      let message: unknown; try { message = JSON.parse(event.data); } catch { current.close(); return; }
      const type = laneFrameType(message);
      if (!session) {
        // The server proves itself first. An unproven server gets no session, so no
        // policy, executor or grant; its socket is closed.
        if (verifying || !hello) return;
        verifying = true;
        const proven = await verifyFlightServer({token, hello, ready: message, installation: api.runtime.id, epoch: options.epoch});
        if (!proven || !open()) { current.close(); return; }
        session = proven.session; send(proven.proof); return;
      }
      if (type === 'pong') return;
      if (type === 'policy') {
        if (policyOffered) { send({type: 'policy-result', accepted: false, code: 'policy-invalid'}); return; }
        policyOffered = true;
        if (lane.draining > 0) {
          const blocker = {source: lane.source, lane: lane.source, kind: 'lane-drain'};
          const admission = (frame: ExtensionAdmissionEvent) => send({type: 'primitive-admission', event: frame} satisfies LaneAdmissionFrame);
          admission({type: 'wait-start', lane: lane.source, blocker, at: Date.now()});
          await lane.drained;
          admission({type: 'wait-end', lane: lane.source, blocker, outcome: open() ? 'completed' : 'cancelled', at: Date.now()});
        }
        if (!open()) return;
        const accepted = await acceptPolicy({session, envelope: (message as {envelope?: unknown}).envelope, hostPermissions: options.hostPermissions()});
        if (!accepted.ok) { policyOffered = false; send({type: 'policy-result', accepted: false, code: accepted.code}); return; }
        if (!open()) return;
        executor = options.executor({chrome: api, policy: accepted.policy, session, maxReplyBytes: laneMaxReplyBytes,
          emit: frame => send(frame.type === 'event' ? {type: 'primitive-event', event: frame.event} satisfies LaneEventFrame
            : {type: 'primitive-admission', event: frame.event} satisfies LaneAdmissionFrame)});
        send({type: 'policy-result', accepted: true}); return;
      }
      if (type === 'primitive' && executor) {
        const reply = await executor.handle((message as {frame?: unknown}).frame);
        send({type: 'primitive-reply', reply}); return;
      }
      // A relayed prepared-credential frame: only on a connection that negotiated it and holds
      // an executor, one at a time, bound to this lane's source and this connection's executor.
      // A reply after the connection ended is never sent (`send` checks the socket).
      if (type === 'credential' && options.credentials && executor) {
        const {id, frame} = message as {id?: unknown; frame?: unknown};
        if (!laneCredentialId(id) || Object.keys(message as object).length !== 3 || utf8Bytes(JSON.stringify(frame ?? null)) > laneCredentialBytes) { current.close(); return; }
        const answer = (reply: LaneCredentialReply) => send(reply);
        if (credentialBusy || !executor.fillPrepared) { answer({type: 'credential-reply', id, ok: false, code: credentialBusy ? 'busy' : 'credential-unavailable'}); return; }
        credentialBusy = true;
        const fill = executor.fillPrepared.bind(executor);
        try {
          const reply = await options.credentials.handle(frame, {source: lane.source, fill});
          answer(utf8Bytes(JSON.stringify(reply ?? null)) > laneCredentialBytes ? {type: 'credential-reply', id, ok: false, code: 'too-large'} : {type: 'credential-reply', id, ok: true, reply});
        } catch (error) { answer({type: 'credential-reply', id, ok: false, code: credentialCode(error)}); }
        finally { credentialBusy = false; }
        return;
      }
      // Anything else breaks the lane contract: this lane's connection ends, no other.
      current.close();
    };
  }
  return {connect() { for (const lane of lanes) connect(lane); }};
}
