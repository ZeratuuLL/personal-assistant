import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {BridgeError} from './errors.js';

const MAX_FRAME_BYTES = 64 * 1024;
const MAX_TOTAL_BYTES = 1024 * 1024;
const MAX_EARLY_RESULTS = 16;
const PROOF_EXPRESSION = 'JSON.stringify({pid:Services.appinfo.processID,profile:Services.dirsvc.get("ProfD",Ci.nsIFile).path})';
type Packet = Record<string, unknown>;
type Phase = 'greeting' | 'process' | 'target' | 'proof' | 'identity' | 'quit';

function record(value: unknown): value is Packet {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function actor(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024;
}
function resultKey(value: unknown): string | undefined {
  if (actor(value)) return `s:${value}`;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return `n:${value}`;
  return undefined;
}

/** Private, fixed-operation RDP client. An acknowledgement does not prove exit or session flush. */
export async function requestFirefoxQuit(options: {
  port: number;
  pid: number;
  profile: string;
  timeoutMs: number;
  signal?: AbortSignal;
  beforeQuit?: () => void;
}): Promise<{acknowledged: boolean}> {
  if (options.signal?.aborted) throw new BridgeError('CANCELLED');
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535 ||
      !Number.isSafeInteger(options.pid) || options.pid <= 0 ||
      typeof options.profile !== 'string' || !path.isAbsolute(options.profile) || options.profile.includes('\0') ||
      !Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0 || options.timeoutMs > 0x7fffffff) {
    throw new BridgeError('BROWSER_CONNECTION_REQUIRED');
  }

  return new Promise((resolve, reject) => {
    const deadline = performance.now() + options.timeoutMs;
    let socket: net.Socket | undefined;
    let finished = false;
    let quitWritten = false;
    let incoming: Buffer = Buffer.alloc(0);
    let totalBytes = 0;
    let phase: Phase = 'greeting';
    let expectedActor = 'root';
    let consoleActor = '';
    let canonicalProfile = '';
    let evaluationID: string | undefined;
    const earlyResults = new Map<string, Packet>();
    const completedIDs = new Set<string>();
    const decoder = new TextDecoder('utf-8', {fatal: true});

    const finish = (error?: BridgeError, acknowledged = false) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
      incoming = Buffer.alloc(0);
      earlyResults.clear();
      if (socket) {
        socket.off('data', onData);
        socket.off('end', disconnected);
        socket.off('close', disconnected);
        // Keep the error handler until close: an already queued socket error must
        // not become an unhandled event after cancellation destroys the socket.
        socket.destroy();
      }
      if (options.signal?.aborted) reject(new BridgeError('CANCELLED'));
      else if (error) reject(error);
      else resolve({acknowledged});
    };
    const fail = () => finish(new BridgeError('BROWSER_CONNECTION_REQUIRED'));
    const abort = () => finish(new BridgeError('CANCELLED'));
    const disconnected = () => quitWritten ? finish() : fail();
    const timer = setTimeout(disconnected, options.timeoutMs);

    const send = (packet: Packet, isQuit = false) => {
      if (finished) return;
      if (options.signal?.aborted) { abort(); return; }
      if (performance.now() >= deadline) { disconnected(); return; }
      try {
        const body = Buffer.from(JSON.stringify(packet));
        if (body.length > MAX_FRAME_BYTES || !socket || socket.destroyed) { fail(); return; }
        if (isQuit) {
          options.beforeQuit?.();
          if (options.signal?.aborted) { abort(); return; }
          if (performance.now() >= deadline) { disconnected(); return; }
          quitWritten = true;
        }
        socket.write(Buffer.concat([Buffer.from(`${body.length}:`), body]));
      } catch { fail(); }
    };
    const beginEvaluation = (nextPhase: 'proof' | 'quit', expression: string) => {
      phase = nextPhase;
      expectedActor = consoleActor;
      evaluationID = undefined;
      earlyResults.clear();
      send({to: consoleActor, type: 'evaluateJSAsync', text: expression}, nextPhase === 'quit');
    };
    const evaluated = (packet: Packet) => {
      if (packet.exception != null || packet.exceptionMessage != null || packet.error != null) { fail(); return; }
      if (phase === 'quit') {
        if (packet.result !== true) { fail(); return; }
        finish(undefined, true);
        return;
      }
      if (typeof packet.result !== 'string') { fail(); return; }
      let proof: unknown;
      try { proof = JSON.parse(packet.result); } catch { fail(); return; }
      if (!record(proof) || proof.pid !== options.pid || typeof proof.profile !== 'string' || !path.isAbsolute(proof.profile) || proof.profile.includes('\0')) { fail(); return; }
      const reportedProfile = proof.profile;
      phase = 'identity';
      fs.realpath(reportedProfile, (error, resolved) => {
        if (finished) return;
        if (error || resolved !== canonicalProfile) { fail(); return; }
        const guard = `Services.appinfo.processID===${JSON.stringify(options.pid)}&&Services.dirsvc.get("ProfD",Ci.nsIFile).path===${JSON.stringify(reportedProfile)}`;
        beginEvaluation('quit', `(()=>{if(!(${guard}))return false;Services.tm.dispatchToMainThread(()=>{if(${guard})Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit);});return true;})()`);
      });
    };
    const onPacket = (packet: Packet) => {
      if (!actor(packet.from)) { fail(); return; }
      if (packet.from !== expectedActor) return;
      if (phase === 'greeting') {
        if (packet.error != null || packet.applicationType !== 'browser') { fail(); return; }
        phase = 'process';
        send({to: 'root', type: 'getProcess', id: 0});
        return;
      }
      if (packet.type === 'evaluationResult') {
        if (phase !== 'proof' && phase !== 'quit') return;
        const id = resultKey(packet.resultID);
        if (id === undefined) { fail(); return; }
        if (evaluationID === undefined) {
          if (completedIDs.has(id)) return;
          if (earlyResults.has(id) || earlyResults.size >= MAX_EARLY_RESULTS) { fail(); return; }
          earlyResults.set(id, packet);
        } else if (id === evaluationID) {
          completedIDs.add(id);
          evaluated(packet);
        }
        return;
      }
      // RDP events are not request replies, including events from the active actor.
      if (typeof packet.type === 'string') return;
      if (packet.error != null) { fail(); return; }
      if (phase === 'process') {
        const descriptor = packet.processDescriptor;
        if (!record(descriptor) || descriptor.id !== 0 || descriptor.isParent !== true || !actor(descriptor.actor)) { fail(); return; }
        expectedActor = descriptor.actor;
        phase = 'target';
        send({to: expectedActor, type: 'getTarget'});
      } else if (phase === 'target') {
        const process = packet.process;
        if (!record(process) || !actor(process.consoleActor)) { fail(); return; }
        consoleActor = process.consoleActor;
        beginEvaluation('proof', PROOF_EXPRESSION);
      } else if (phase === 'proof' || phase === 'quit') {
        const id = resultKey(packet.resultID);
        if (evaluationID !== undefined || id === undefined || completedIDs.has(id)) { fail(); return; }
        evaluationID = id;
        const early = earlyResults.get(id);
        earlyResults.clear();
        if (early) { completedIDs.add(id); evaluated(early); }
      } else fail();
    };
    function onData(chunk: Buffer) {
      if (finished) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_TOTAL_BYTES) { fail(); return; }
      incoming = Buffer.concat([incoming, chunk]);
      while (!finished && incoming.length) {
        const separator = incoming.indexOf(58);
        if (separator === -1) {
          if (incoming.length > 5 || !/^[1-9][0-9]{0,4}$/.test(incoming.toString('latin1'))) fail();
          return;
        }
        if (separator < 1 || separator > 5 || !/^[1-9][0-9]{0,4}$/.test(incoming.subarray(0, separator).toString('latin1'))) { fail(); return; }
        const length = Number(incoming.subarray(0, separator).toString('latin1'));
        if (length > MAX_FRAME_BYTES) { fail(); return; }
        if (incoming.length < separator + 1 + length) return;
        const body = incoming.subarray(separator + 1, separator + 1 + length);
        incoming = incoming.subarray(separator + 1 + length);
        let packet: unknown;
        try { packet = JSON.parse(decoder.decode(body)); } catch { fail(); return; }
        if (!record(packet)) { fail(); return; }
        onPacket(packet);
      }
    }

    options.signal?.addEventListener('abort', abort, {once: true});
    if (options.signal?.aborted) { abort(); return; }
    // The same deadline covers canonicalization, connecting, proof and dispatch.
    fs.realpath(options.profile, (error, resolved) => {
      if (finished) return;
      if (error) { fail(); return; }
      if (performance.now() >= deadline) { disconnected(); return; }
      canonicalProfile = resolved;
      try {
        socket = net.createConnection({host: '127.0.0.1', port: options.port});
        socket.on('data', onData);
        socket.on('error', disconnected);
        socket.on('end', disconnected);
        socket.on('close', disconnected);
        const connectedSocket = socket;
        connectedSocket.once('close', () => connectedSocket.off('error', disconnected));
      } catch { fail(); }
    });
  });
}
