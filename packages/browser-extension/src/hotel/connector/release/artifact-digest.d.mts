export const artifactDigestExcludedFiles: readonly string[];
export const artifactDigestExcludedManifestKeys: readonly string[];
export function artifactDigest(files: ReadonlyMap<string, Uint8Array | string>, embeddedDigest: string): string;
