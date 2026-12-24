// Sessions, requests, operations, tabs, documents and identities are all named by
// opaque 128-bit identifiers. A tab, document or identity handle is issued by the
// extension and is valid only inside the operation that owns it. Equal document
// handles mean the same browser document; identity handles imply nothing about
// whether two reads named the same account.
export type Id = string;
export function validId(value: unknown): value is Id {
  return typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
}
export function newId(): Id {
  return [...globalThis.crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
