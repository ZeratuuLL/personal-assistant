// Types for hotel-injection-trace.mjs (imported by the trace tests).
export declare const repositoryRoot: string;
export declare const FORMAT: string;
export declare const VERSION: number;
export declare const TOOLCHAIN_PACKAGES: readonly string[];
export declare const INSTALL_METHOD: string;
export interface TraceRecord {file: string; test: string; seq: number; type: string; [key: string]: unknown}
export interface TraceHeader {format: string; version: number; files: string[]; testStatus: number | null; toolchain: Record<string, string>; install: {method: string; lockfileSha256: string} | null}
export interface Difference {change: 'modified' | 'added' | 'removed'; file: string; test: string; seq?: number; headSeq?: number; type: string; path?: string; before?: unknown; after?: unknown; absent?: 'before' | 'after'; record?: Record<string, unknown>; status?: 'allowed' | 'unlisted'; entry?: string}
export interface LeafChange {path: string; before?: unknown; after?: unknown; absent?: 'before' | 'after'}
export type Delta =
    | {file: string; test: string; change: 'modified'; seq: number; headSeq: number; changes: LeafChange[]}
    | {file: string; test: string; change: 'added'; headSeq: number; record: Record<string, unknown>}
    | {file: string; test: string; change: 'removed'; seq: number; record: Record<string, unknown>};
export interface ManifestEntry {id: string; category: 'D1-a' | 'D1-b' | 'D1-c'; baseline: string; source: string; provider: string; operation: string; fixture: string; explanation: string; tests: {positive: string[]; negative: string[]}; deltas: Delta[]}
export interface Manifest {entries: ManifestEntry[]}
export interface Comparison {ok: boolean; problems: string[]; differences: Difference[]; unlisted: Difference[]; absent: {entry: string; delta: Delta; change?: LeafChange}[]}
export declare function defaultSuite(tree?: string): string[];
export declare function toolchain(tree?: string): Record<string, string>;
export declare function mergeShards(directory: string, files: readonly string[], testStatus?: number | null, tools?: Record<string, string>, install?: {method: string; lockfileSha256: string} | null): string;
export declare function exportRevision(rev: string, into?: string): string;
export declare function exportWorkingTree(into?: string): string;
export declare function defaultSourceCache(): string;
export declare function installModules(tree: string, options?: {sourceCache?: string}): {method: string; lockfileSha256: string};
export declare function recordTrace(options: {tree: string; files?: string[]; shards?: string; concurrency?: number}): {text: string; status: number | null; output: string};
export declare function parseTrace(text: string): {header: TraceHeader; tests: Map<string, TraceRecord[]>};
export declare function differences(base: ReturnType<typeof parseTrace>, head: ReturnType<typeof parseTrace>): Difference[];
export declare function validateManifest(manifest: unknown): string[];
export declare function headerProblems(header: unknown, side: string): string[];
export declare function evidenceProblems(base: ReturnType<typeof parseTrace>, head: ReturnType<typeof parseTrace>): string[];
export declare function compareTraces(baseText: string, headText: string, manifest?: Manifest): Comparison;
