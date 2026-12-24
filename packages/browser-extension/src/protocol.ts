// A profile alias: [a-z0-9_-] segments joined by single dots, 32 characters at most.
// Source names take no dots.
export function validProfile(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 32 && /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/.test(value);
}
export function exactKeys(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort());
}
// A salted account digest: the only account fact the extension carries.
export interface AccountProof { salt: string; identityDigest: string }
export function validProof(value: unknown): value is AccountProof {
  return exactKeys(value, ['salt', 'identityDigest']) && typeof value.salt === 'string' && /^[a-f0-9]{64}$/.test(value.salt) &&
    typeof value.identityDigest === 'string' && /^[a-f0-9]{64}$/.test(value.identityDigest);
}
