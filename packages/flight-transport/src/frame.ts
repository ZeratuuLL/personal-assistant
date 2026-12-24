// Frame bounds shared by every flight connection: the legacy flight transport
// (wire.ts) and the per-airline lanes (lane-wire.ts). Provider-neutral, so the
// extension's lanes import it without the legacy page-operation vocabulary.

export const limits = {
  // Every frame, both directions, in UTF-8 bytes. Before `ready` the smaller bound applies.
  frameBytes: 1_000_000,
  handshakeFrameBytes: 8192,
  // A request's own deadline, enforced by the extension and backed locally.
  requestTimeoutMs: 30_000,
  // How long after a request's deadline the local side still accepts its response.
  responseGraceMs: 2000,
  // An operation's whole lifetime, enforced by the extension: at its end the
  // extension closes the operation's tabs even if the local side has stalled.
  operationLifetimeMs: 1_200_000,
  requestsInFlight: 8,
  tabsPerOperation: 1,
} as const;

export function utf8Bytes(text: string): number { return new TextEncoder().encode(text).byteLength; }
