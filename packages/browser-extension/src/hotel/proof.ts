export async function hotelAccountProof(salt:string,identity:string){
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(salt+'\0'+identity));
 return {salt,identityDigest:[...new Uint8Array(digest)].map(value=>value.toString(16).padStart(2,'0')).join('')};
}

/** A proof consumes captured own-data only. It has no browser/SDK/fetch access. */
export async function capturedIdentityProof(salt: string, values: readonly unknown[], validation: string) {
 const present = values.filter(value => value !== undefined);
 if (!present.length) return {digest: null, shape: 'absent' as const};
 const normalize = (value: unknown): string | null => {
  if (validation === 'decimal-member-4-32' || validation === 'positive-guest-id') {
   if (typeof value === 'number' && (!Number.isSafeInteger(value) || value <= 0)) return null;
   if (typeof value !== 'string' && typeof value !== 'number') return null;
   const text = String(value);
   return (validation === 'positive-guest-id' ? /^[1-9][0-9]{0,31}$/ : /^[0-9]{4,32}$/).test(text) ? text : null;
  }
  const maximum = validation === 'uid-1-256' ? 256 : 64;
  return typeof value === 'string' && value.length > 0 && value.length <= maximum && !/[\x00-\x1f\x7f]/.test(value) ? value : null;
 };
 const normalized = present.map(normalize);
 if (normalized.some(value => value === null)) return {digest: null, shape: 'invalid' as const};
 if (new Set(normalized).size !== 1) return {digest: null, shape: 'conflict' as const};
 return {digest: (await hotelAccountProof(salt, normalized[0]!)).identityDigest, shape: 'valid' as const};
}
