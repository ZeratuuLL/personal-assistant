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
      const manifest = JSON.parse(bytes.toString('utf8'));
      if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error('Invalid artifact manifest');
      for (const key of artifactDigestExcludedManifestKeys) delete manifest[key];
      bytes = Buffer.from(JSON.stringify(canonical(manifest)));
    } else if (name === 'worker.js') {
      const worker = bytes.toString('utf8');
      const needle = JSON.stringify(embeddedDigest);
      if (worker.split(needle).length !== 2) throw new Error('Invalid embedded artifact digest');
      bytes = Buffer.from(worker.replace(needle, JSON.stringify(zeroDigest)));
    }
    hash.update(JSON.stringify([name, bytes.length]) + '\n');
    hash.update(bytes);
  }
  return hash.digest('hex');
}
