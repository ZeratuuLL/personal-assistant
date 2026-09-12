import { resources, resourceSummary, type ResourceResult, type ResourceSummary } from './protocol.js';
export class BodyLimit extends Error {}
export async function readBounded(response: Response, limit: number, signal?: AbortSignal): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', cancel, {once:true});
  try {
    while (true) {
      signal?.throwIfAborted();
      const next = await reader.read();
      signal?.throwIfAborted();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > limit) { await reader.cancel(); throw new BodyLimit(); }
      chunks.push(next.value);
    }
  } finally { signal?.removeEventListener('abort', cancel); reader.releaseLock(); }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(body);
}
export async function checkResources(fetcher: typeof fetch = fetch, signal?: AbortSignal): Promise<ResourceSummary> {
  const rows: ResourceResult[] = [];
  for (const target of resources) {
    const start = Date.now();
    const row: ResourceResult = {label: target.label, status: 0, type: 'error', redirected: false,
      durationMs: 0, content: 'network-error', formMarkers: null, keyCount: null};
    const timeout = AbortSignal.timeout(20000);
    const combined = signal ? AbortSignal.any([timeout, signal]) : timeout;
    try {
      if (signal?.aborted) throw signal.reason;
      const response = await fetcher(target.url, {credentials:'include', redirect:'manual', cache:'no-store', signal:combined});
      row.status = response.status; row.type = response.type; row.redirected = response.redirected;
      if (['opaque','opaqueredirect'].includes(response.type)) row.content = 'unavailable';
      else {
        const mime = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
        const body = await readBounded(response, target.limit);
        if (target.label === 'document' && mime === 'text/html') {
          row.content = 'html';
          // Static marker presence is not rendered DOM or authentication evidence.
          row.formMarkers = body.includes('userId-input') && body.includes('password-input');
        } else if (target.label === 'page-data' && (mime === 'application/json' || mime.endsWith('+json'))) {
          let parsed: unknown;
          try { parsed = JSON.parse(body); } catch { /* Only the shape is returned. */ }
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.keys(parsed).length <= 10000) {
            row.content = 'json-object'; row.keyCount = Object.keys(parsed).length;
          } else row.content = 'unexpected';
        } else row.content = 'unexpected';
      }
    } catch (error) {
      row.content = error instanceof BodyLimit ? 'too-large' : timeout.aborted ? 'timeout' : 'network-error';
    }
    row.durationMs = Math.min(60000, Math.max(0, Date.now() - start));
    rows.push(row);
    if (signal?.aborted) throw signal.reason;
  }
  return resourceSummary({authentication:'unverified', resources:rows});
}
