// Types for generate-hotel-primitives.mjs (imported by the generation tests).
export type PartSource = string | {contents: string; resolveDir: string};
export interface PartSpec {source: PartSource; export: string}
export interface DispatchSpec {select: string; providers: Record<'hilton' | 'ihg' | 'marriott', {origin: string; part: PartSpec}>}
export type EntrySpec = PartSpec | {core: PartSpec; provider: PartSpec; params: string; args: string} | {core: PartSpec; dispatch: DispatchSpec; params: string; args: string};
export interface KindSpec {
    legacyName: string; world: 'ISOLATED' | 'MAIN'; type: {module: string; export: string};
    freeAllowlist: readonly string[]; globals: readonly string[];
    entries: Record<string, EntrySpec>; providers: Record<'hilton' | 'ihg' | 'marriott', string>;
}
export interface ProbeSpec {entry: string; world: 'ISOLATED'; source: string; globals: readonly string[]}
export type ProbeName = 'pin' | 'href' | 'same' | 'ready';
export interface GeneratedEntry {kind: string; probe?: ProbeName; text: string; digest: string; bytes: number; free?: string[]; globals?: string[]}
export interface GenerationResult {inputDigest: string; entries: Record<string, GeneratedEntry>; files: Record<'injections.mjs' | 'injections.d.mts', string>}
export declare const packageDirectory: string;
export declare const primitivesDirectory: string;
export declare const generatedDirectory: string;
export declare const distGeneratedDirectory: string;
export declare const providers: readonly ['hilton', 'ihg', 'marriott'];
export declare const serializeOptions: Readonly<Record<string, unknown>>;
export declare const probes: Readonly<Record<ProbeName, ProbeSpec>>;
export declare const manifest: Readonly<Record<'document' | 'capture' | 'network', KindSpec>>;
export declare class GenerationError extends Error { readonly rule: string; }
export declare function analyzeIdentifiers(texts: Record<string, string>): Record<string, {free: string[]; globals: string[]}>;
export declare function generate(options?: {kinds?: Record<string, KindSpec>; probes?: Readonly<Record<ProbeName, ProbeSpec>>; verify?: boolean; overrides?: Record<string, string>}): GenerationResult;
export declare function staleFiles(result: Pick<GenerationResult, 'files'>, directory?: string): string[];
export declare function writeGenerated(result: Pick<GenerationResult, 'files'>, directory?: string): void;
export declare function ensureGenerated(options?: {dist?: boolean}): GenerationResult;
