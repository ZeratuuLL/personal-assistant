// Node-only release tooling. Imports node:crypto, so it must never be imported
// from extension entry points or anything a browser bundle can reach; it is used
// by build and installer code that runs in Node.
//
// Injectivity argument
// ====================
// Claim: over accepted inputs (inputs for which artifactDigest does not throw),
// two artifacts produce the same hashed stream only if they are equal modulo
// these explicit exclusions:
//   (E1) the files config.js, build-identity.json, the per-installation
//        configuration files installation-listener.json and
//        installation-capability.json (Ruling 5 Q1: written, re-protected and
//        removed only by the deliberate installer, never in the release) and
//        the device's flight connection configuration flight-bridge.json
//        (written only by the device writer, src/device);
//   (E2) the top-level manifest member "key";
//   (E3) the value of the embedded self-digest literal in worker.js (its
//        position is hashed, see S4);
//   (E4) manifest differences that Chromium's JSON parser maps to the same
//        value: insignificant whitespace, object member order and string
//        escape spelling ("a" vs "a").
// Collision resistance of SHA-256 then carries the claim from stream to digest.
//
// The stream is, for each included file name in sorted order, a header line
// JSON.stringify([name, length]) + "\n" (worker.js: [name, length, offset])
// followed by exactly `length` normalized bytes. Each step is injective:
//
//   S1 file set. Names are strings matching namePattern, which excludes '"',
//      '\\', control characters and newlines, so JSON.stringify(name) is the
//      name between quotes and the header has no newline. Map keys are
//      distinct; sorting only fixes an order, and the set is recovered from
//      the stream, so order carries no information. Excluded names (E1) are
//      dropped; all others, including case variants such as Config.js, are
//      hashed.
//   S2 framing. The stream decodes uniquely: read to the first "\n", parse the
//      header (name, length, optional offset), take exactly `length` bytes,
//      repeat. File content can never be read as a header because the length
//      says where content ends.
//   S3 bytes. A Uint8Array is hashed as is. A string must be well-formed
//      UTF-16 (lone surrogates are rejected) and is encoded as UTF-8, which is
//      injective on well-formed strings. Any other value is rejected.
//   S4 worker.js. The quoted embedded digest Q = JSON.stringify(D) must occur
//      exactly once, at byte offset `at`; it is replaced by the equally long
//      quoted zero placeholder and `at` is hashed in the header. Given
//      (normalized bytes N, at, D) the original is N[0,at) + Q + N[at+66,...),
//      so the map is injective once D is fixed: two workers with equal headers
//      and bytes differ only in the 64 hex characters at [at+1, at+65), which
//      is E3. Moving the literal to another position, or swapping it with
//      another 64-hex literal (including the zero placeholder), changes `at`.
//      E3 is safe for self-consistent artifacts: a verifier requires
//      D == artifactDigest(files, D), and the stream does not depend on D, so
//      at most one non-placeholder D is consistent for a given stream.
//   S5 manifest.json.
//      a. Bytes are decoded as UTF-8 with fatal errors, which is injective;
//         a leading BOM is kept by the decoder and then rejected by the
//         parser (conservative; Chromium would strip it).
//      b. The text is parsed as JSON. Two accepted texts parse to the same
//         value only if they differ by E4 or by a duplicate member or number
//         spelling. Duplicate members (last wins) are rejected by the scanner.
//         Every number lexeme must equal String(Number(lexeme)), so the lexeme
//         is a function of the parsed value; this also keeps Chromium's
//         integer/double distinction (3 vs 3.0), and non-finite values and
//         negative zero, which cannot be canonical, are rejected.
//      c. Top-level "key" is removed (E2); nested "key" members are kept.
//      d. serialize() writes the value with members in sorted key order and
//         JSON.stringify for strings, numbers, booleans and null. It is a
//         valid JSON text that JSON.parse maps back to the same value (string
//         escaping is lossless for any JS string, numbers are finite and not
//         negative zero), so serialize is injective on parsed values. Its
//         output is well-formed (JSON.stringify escapes lone surrogates), so
//         the final UTF-8 encoding is injective too.
//   S6 other files are hashed byte for byte.
// The embedded digest D is only an input to S4, so the stream as a whole is
// injective modulo E1-E4.
import {createHash} from 'node:crypto';

const zeroDigest = '0'.repeat(64);
const digestPattern = /^[a-f0-9]{64}$/;
const namePattern = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

// Explicit exclusions. Installation-specific config, the generated identity
// sidecar (it records the digest, so it cannot be an input), the per-installation
// pairing-ingress configuration (S-N9-pairing; its names are fixed, flat and
// match namePattern, so dropping them is a name-set exclusion exactly like
// config.js and leaves S1-S6 unchanged), the device's flight connection
// configuration and its lane ports (the same kind of flat name-set exclusion)
// and the manifest public key are not part of the artifact digest.
export const artifactDigestExcludedFiles = Object.freeze(['config.js', 'build-identity.json', 'installation-listener.json', 'installation-capability.json', 'flight-bridge.json', 'flight-lanes.json']);
export const artifactDigestExcludedManifestKeys = Object.freeze(['key']);

function invalidManifest() {
  return new Error('Invalid artifact manifest');
}

// S5d: canonical JSON with sorted members, independent of property
// enumeration order (which lists integer-like keys first).
function serialize(value) {
  if (Array.isArray(value)) return `[${value.map(serialize).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${serialize(value[key])}`).join(',')}}`;
  }
  if (typeof value === 'number' && (!Number.isFinite(value) || Object.is(value, -0))) throw invalidManifest();
  return JSON.stringify(value);
}

// S5b: JSON.parse would silently merge distinct manifests, so reject duplicate
// object keys (last-wins) and any number spelling that is not its own
// canonical form (3.0, 1e2, 3.0000000000000001, -0, 1e400). Runs only on text
// JSON.parse already accepted, so the token boundaries are those of JSON.
const numberToken = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
function assertDistinctKeysAndCanonicalNumbers(text) {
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
          if (top.keys.has(value)) throw invalidManifest();
          top.keys.add(value);
        }
      }
      continue;
    }
    if (c === '-' || (c >= '0' && c <= '9')) {
      numberToken.lastIndex = i;
      const lexeme = numberToken.exec(text)?.[0];
      if (!lexeme || lexeme !== String(Number(lexeme))) throw invalidManifest();
      i += lexeme.length;
      continue;
    }
    if (c === '{') stack.push({keys: new Set()});
    else if (c === '[') stack.push({});
    else if (c === '}' || c === ']') stack.pop();
    i++;
  }
}

// S3.
function toBytes(value) {
  if (typeof value === 'string') {
    if (!value.isWellFormed()) throw new Error('Invalid artifact file content');
    return Buffer.from(value, 'utf8');
  }
  if (value instanceof Uint8Array) return Buffer.from(value);
  throw new Error('Invalid artifact file content');
}

function normalizeManifest(bytes) {
  let text;
  let manifest;
  try {
    text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
    manifest = JSON.parse(text);
  } catch {
    throw invalidManifest();
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw invalidManifest();
  assertDistinctKeysAndCanonicalNumbers(text);
  for (const key of artifactDigestExcludedManifestKeys) delete manifest[key];
  return Buffer.from(serialize(manifest), 'utf8');
}

// S4: returns the normalized bytes and the offset of the self-digest slot.
function normalizeWorker(bytes, embeddedDigest) {
  const needle = Buffer.from(JSON.stringify(embeddedDigest));
  const at = bytes.indexOf(needle);
  if (at < 0 || bytes.indexOf(needle, at + 1) >= 0) throw new Error('Invalid embedded artifact digest');
  return {bytes: Buffer.concat([bytes.subarray(0, at), Buffer.from(JSON.stringify(zeroDigest)), bytes.subarray(at + needle.length)]), at};
}

// Deterministic sha256 over a flat artifact tree (file name -> bytes); see the
// injectivity argument above for the stream format.
export function artifactDigest(files, embeddedDigest) {
  if (typeof embeddedDigest !== 'string' || !digestPattern.test(embeddedDigest) || !files.has('worker.js') || !files.has('manifest.json')) {
    throw new Error('Invalid artifact digest input');
  }
  const hash = createHash('sha256');
  const names = [...files.keys()];
  if (names.some(name => typeof name !== 'string')) throw new Error('Invalid artifact file name');
  for (const name of names.filter(name => !artifactDigestExcludedFiles.includes(name)).sort()) {
    if (!namePattern.test(name)) throw new Error('Invalid artifact file name');
    let bytes = toBytes(files.get(name));
    const header = [name];
    if (name === 'manifest.json') {
      bytes = normalizeManifest(bytes);
      header.push(bytes.length);
    } else if (name === 'worker.js') {
      const worker = normalizeWorker(bytes, embeddedDigest);
      bytes = worker.bytes;
      header.push(bytes.length, worker.at);
    } else {
      header.push(bytes.length);
    }
    hash.update(JSON.stringify(header) + '\n');
    hash.update(bytes);
  }
  return hash.digest('hex');
}
