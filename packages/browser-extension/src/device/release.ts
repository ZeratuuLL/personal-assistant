// The consolidated extension release a device installs: the flat built directory
// (dist/joint-browser-extension) with its self-embedded build digest.
import fs from 'node:fs';
import path from 'node:path';
import {artifactDigest, artifactDigestExcludedFiles} from '../hotel/connector/release/artifact-digest.mjs';
import {DeviceError} from './errors.js';

export interface DeviceRelease {
  /** The manifest version. */
  release: string;
  /** The verified artifact digest embedded in worker.js. */
  build: string;
  /** Every shipped file; manifest.json without the device key. */
  files: ReadonlyMap<string, Buffer>;
}

/** Extension entry names: flat, portable lowercase ASCII (no case aliases on macOS). */
export const extensionFileName = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const maxExtensionFileBytes = 2 * 1024 * 1024;
export const maxReleaseFiles = 64;
const releaseVersion = /^\d+(?:\.\d+){0,3}$/;
const zeroDigest = '0'.repeat(64);
const quotedDigest = /"([a-f0-9]{64})"/g;

/** The unique non-placeholder digest D in worker.js with artifactDigest(files, D) === D.
 * At most one such D exists for a stream (artifact-digest.mjs, S4). */
function embeddedBuild(files: ReadonlyMap<string, Buffer>): string | undefined {
  const worker = files.get('worker.js')!.toString('latin1');
  const found = new Set<string>();
  for (const match of worker.matchAll(quotedDigest)) {
    const candidate = match[1]!;
    if (candidate === zeroDigest || found.has(candidate)) continue;
    try { if (artifactDigest(files, candidate) === candidate) found.add(candidate); } catch { /* not the embedded slot */ }
  }
  return found.size === 1 ? [...found][0] : undefined;
}

/** Strict release checks shared by the reader and installed-state verification. */
export function verifyReleaseFiles(files: ReadonlyMap<string, Buffer>, build: string): string {
  if (!files.has('worker.js') || !files.has('manifest.json') || files.size > maxReleaseFiles) throw new DeviceError('release-invalid');
  for (const [name, bytes] of files)
    if (!extensionFileName.test(name) || artifactDigestExcludedFiles.includes(name) || bytes.length > maxExtensionFileBytes) throw new DeviceError('release-invalid');
  let manifest: unknown;
  try { manifest = JSON.parse(files.get('manifest.json')!.toString('utf8')); } catch { throw new DeviceError('release-invalid'); }
  const value = manifest as Record<string, unknown>;
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.manifest_version !== 3 || typeof value.name !== 'string' || !value.name.trim() ||
      typeof value.version !== 'string' || !releaseVersion.test(value.version) || value.version.length > 32) throw new DeviceError('release-invalid');
  let computed: string;
  try { computed = artifactDigest(files, build); } catch { throw new DeviceError('release-digest'); }
  if (build === zeroDigest || computed !== build) throw new DeviceError('release-digest');
  return value.version;
}

/** Read a built release directory. `expectedBuild`, when given (the hotel connector's
 * explicit build), must equal the embedded digest. Every entry must be a regular file;
 * per-installation configuration names are never part of a release. */
export function readDeviceRelease(directory: string, expectedBuild?: string): DeviceRelease {
  const files = new Map<string, Buffer>();
  try {
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new DeviceError('release-invalid');
    for (const name of fs.readdirSync(directory).sort()) {
      const file = path.join(directory, name), entry = fs.lstatSync(file);
      if (!entry.isFile() || entry.isSymbolicLink() || entry.size > maxExtensionFileBytes) throw new DeviceError('release-invalid');
      files.set(name, fs.readFileSync(file));
    }
  } catch (error) { if (error instanceof DeviceError) throw error; throw new DeviceError('release-invalid'); }
  if (!files.has('worker.js')) throw new DeviceError('release-invalid');
  const build = embeddedBuild(files);
  if (build === undefined || (expectedBuild !== undefined && build !== expectedBuild)) throw new DeviceError('release-digest');
  return {release: verifyReleaseFiles(files, build), build, files};
}
