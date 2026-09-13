import type { Page, Request, Response } from 'playwright-core';
import { diagnosticRecorder, type DiagnosticStep } from './diagnostics.js';

const failures: Record<string, DiagnosticStep> = {
  'net::ERR_HTTP2_PROTOCOL_ERROR': 'network-http2-error',
  'net::ERR_NAME_NOT_RESOLVED': 'network-dns-error',
  'net::ERR_CONNECTION_RESET': 'network-connection-reset',
  'net::ERR_CONNECTION_TIMED_OUT': 'network-timeout',
  'net::ERR_TIMED_OUT': 'network-timeout',
};
const statuses: Record<number, DiagnosticStep> = {
  400: 'network-http-400', 401: 'network-http-401', 403: 'network-http-403',
  409: 'network-http-409', 412: 'network-http-412', 428: 'network-http-428',
  429: 'network-http-429', 444: 'network-http-444',
};

const blockedPageData=new WeakSet<Page>();
export const hasBlockedPageData=(page:Page):boolean=>blockedPageData.has(page);

// Only first-party documents and data requests; no URLs, headers, payloads,
// account identifiers, or raw errors leave this collector.
export function observeNetwork(page: Page, hostname: string): () => void {
  blockedPageData.delete(page);
  const record = diagnosticRecorder();
  const seen = new Set<DiagnosticStep>();
  const once = (step: DiagnosticStep) => { if (!seen.has(step)) { seen.add(step); record(step); } };
  const relevant = (request: Request) => {
    try {
      const host = new URL(request.url()).hostname;
      return (host === hostname || host.endsWith('.' + hostname)) &&
        ['document', 'xhr', 'fetch'].includes(request.resourceType());
    } catch { return false; }
  };
  const response = (value: Response) => {
    if (!relevant(value.request())) return;
    const status = value.status();
    if(status===444)blockedPageData.add(page);
    const step = statuses[status] ?? (status >= 500 ? 'network-http-5xx' : status >= 400 ? 'network-http-4xx' : undefined);
    if (step) once(step);
  };
  const failed = (request: Request) => {
    if (!relevant(request)) return;
    const error = request.failure()?.errorText;
    if (error === 'net::ERR_ABORTED') return;
    once(failures[error ?? ''] ?? 'network-request-failed');
  };
  page.on('response', response);
  page.on('requestfailed', failed);
  return () => { page.off('response', response); page.off('requestfailed', failed); };
}
