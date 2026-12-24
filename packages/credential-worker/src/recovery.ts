export type Credential={username:string;password:string};
export function validCredential(value: unknown): value is Credential {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return Object.keys(v).sort().join(',')==='password,username'&&typeof v.username==='string'&&typeof v.password==='string'&&
    v.username.length>0&&v.username.length<=1024&&v.password.length>0&&v.password.length<=4096;
}
