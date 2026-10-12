// Node-only release tooling. Imports node:crypto, so it must never be imported
// from extension entry points or anything a browser bundle can reach; it is used
// by build and installer code that runs in Node.
import {createHash} from 'node:crypto';

const zeroDigest = '0'.repeat(64);
const digestPattern = /^[a-f0-9]{64}$/;
const namePattern = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

// Explicit exclusions. Installation-specific config, the generated identity
// sidecar (it records the digest, so it cannot be an input) and the manifest
// public key are not part of the artifact digest.
export const artifactDigestExcludedFiles = Object.freeze(['config.js', 'build-identity.json']);
export const artifactDigestExcludedManifestKeys = Object.freeze(['key']);

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

// JSON.parse/stringify would silently merge distinct manifests, so reject
// anything that cannot round-trip: duplicate object keys (last-wins), non-finite
// numbers (1e400 -> Infinity -> null), negative zero (-0 -> 0) and any number
// spelling that is not its own canonical form.
const numberToken = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
function assertDistinctKeys(text) {
  const stack = [];
  let i = 0;
  const readString = () => {
    const start = i++;
    while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
    return JSON.parse(text.slice(start, ++i));
  };
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      const value = readString();
      const top = stack[stack.length - 1];
      if (top && top.keys) {
        let j = i;
        while (/\s/.test(text[j] ?? '')) j++;
        if (text[j] === ':') {
          if (top.keys.has(value)) throw new Error('Invalid artifact manifest');
          top.keys.add(value);
        }
      }
      continue;
    }
    if (c === '-' || (c >= '0' && c <= '9')) {
      // Number tokens must be canonical so distinct spellings (3 vs 3.0 vs
      // 3.0000000000000001, 1e2 vs 100, -0) can never share a digest.
      numberToken.lastIndex = i;
      const lexeme = numberToken.exec(text)?.[0];
      if (!lexeme || lexeme !== String(Number(lexeme))) throw new Error('Invalid artifact manifest');
      i += lexeme.length;
      continue;
    }
    if (c === '{') stack.push({keys: new Set()});
    else if (c === '[') stack.push({});
    else if (c === '}' || c === ']') stack.pop();
    i++;
  }
}

function assertRepresentable(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Object.is(value, -0)) throw new Error('Invalid artifact manifest');
  } else if (Array.isArray(value)) value.forEach(assertRepresentable);
  else if (value && typeof value === 'object') Object.values(value).forEach(assertRepresentable);
}

function toBytes(value) {
  return typeof value === 'string' ? Buffer.from(value, 'utf8') : Buffer.from(value);
}

// Deterministic sha256 over a flat artifact tree (file name -> bytes), in
// filename order. Normalization: worker.js has its embedded self-digest replaced
// by the zero placeholder; manifest.json is re-serialized with sorted keys and
// the installation public key removed.
export function artifactDigest(files, embeddedDigest) {
  if (typeof embeddedDigest !== 'string' || !digestPattern.test(embeddedDigest) || !files.has('worker.js') || !files.has('manifest.json')) {
    throw new Error('Invalid artifact digest input');
  }
  const hash = createHash('sha256');
  for (const name of [...files.keys()].filter(name => !artifactDigestExcludedFiles.includes(name)).sort()) {
    if (!namePattern.test(name)) throw new Error('Invalid artifact file name');
    let bytes = toBytes(files.get(name));
    if (name === 'manifest.json') {
      let text;
      try {
        text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
      } catch {
        throw new Error('Invalid artifact manifest');
      }
      const manifest = JSON.parse(text);
      if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error('Invalid artifact manifest');
      assertDistinctKeys(text);
      assertRepresentable(manifest);
      for (const key of artifactDigestExcludedManifestKeys) delete manifest[key];
      bytes = Buffer.from(JSON.stringify(canonical(manifest)));
    } else if (name === 'worker.js') {
      // Operate on bytes: decoding would collapse distinct invalid sequences.
      const needle = Buffer.from(JSON.stringify(embeddedDigest));
      const at = bytes.indexOf(needle);
      if (at < 0 || bytes.indexOf(needle, at + 1) >= 0) throw new Error('Invalid embedded artifact digest');
      bytes = Buffer.concat([bytes.subarray(0, at), Buffer.from(JSON.stringify(zeroDigest)), bytes.subarray(at + needle.length)]);
    }
    hash.update(JSON.stringify([name, bytes.length]) + '\n');
    hash.update(bytes);
  }
  return hash.digest('hex');
}
