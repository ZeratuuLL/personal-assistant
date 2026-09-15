export type DeltaResultsLocation = 'ready' | 'waiting' | 'unrecognized' | 'untrusted' | 'provider-error';

// Serialized by the browser. Fixed read-only predicate: no values, controls or
// network requests are changed. These are the existing result parser's paths.
export function deltaResultsLocation(phase: 'outbound' | 'return'): DeltaResultsLocation {
  if (location.origin !== 'https://www.delta.com') return 'untrusted';
  for (const node of document.querySelectorAll('p,span,div')) {
    if (!node.children.length && /\bSFAF\d{3,12}\b/.test(node.textContent ?? '') &&
        node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden') return 'provider-error';
  }
  const expected = phase === 'outbound' ? '/flightsearch/search-results' : '/flightsearch/search-results/return';
  if (location.pathname === expected) return 'ready';
  const preceding = phase === 'outbound' ? '/flightsearch/book-a-flight' : '/flightsearch/search-results';
  if (location.pathname === preceding || document.readyState !== 'complete') return 'waiting';
  return 'unrecognized';
}
