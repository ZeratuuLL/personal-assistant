// Types for hotel-injection-trace.mjs (imported by the trace tests).
export declare const repositoryRoot: string;
export declare const FORMAT: string;
export declare const VERSION: number;
export interface TraceRecord {file: string; test: string; seq: number; type: string; [key: string]: unknown}
export interface Difference {change: 'modified' | 'added' | 'removed'; file: string; test: string; seq?: number; headSeq?: number; type: string; path?: string; before?: unknown; after?: unknown; record?: unknown; status?: 'allowed' | 'unlisted' | 'timing'; entry?: string}
export interface Delta {file: string; test: string; change: 'modified' | 'added' | 'removed'; seq?: number; headSeq?: number; paths?: string[]; values?: Record<string, {before: unknown; after: unknown}>; record?: unknown}
export interface ManifestEntry {id: string; category: 'D1-a' | 'D1-b' | 'D1-c'; baseline: string; source: string; provider: string; operation: string; fixture: string; explanation: string; tests: {positive: string[]; negative: string[]}; deltas: Delta[]}
export interface Manifest {entries: ManifestEntry[]}
export interface Comparison {ok: boolean; problems: string[]; differences: Difference[]; unlisted: Difference[]; absent: {entry: string; delta: Delta}[]; timing: Difference[]}
export declare function defaultSuite(tree?: string): string[];
export declare function mergeShards(directory: string, files: readonly string[], testStatus?: number | null): string;
export declare function exportRevision(rev: string, into?: string): string;
export declare function linkModules(tree: string): void;
export declare function recordTrace(options?: {tree?: string; files?: string[]; shards?: string; concurrency?: number}): {text: string; status: number | null; output: string};
export declare function parseTrace(text: string): {header: {format: string; version: number; files: string[]; testStatus: number | null}; tests: Map<string, TraceRecord[]>};
export declare function differences(base: ReturnType<typeof parseTrace>, head: ReturnType<typeof parseTrace>): Difference[];
export declare function validateManifest(manifest: unknown): string[];
export declare const TIMING_DEPENDENT: readonly {file: string; test: string; reason: string}[];
export declare function compareTraces(baseText: string, headText: string, manifest?: Manifest, options?: {strictTiming?: boolean; allowFailures?: boolean}): Comparison;
