// Types for hotel-build.mjs.
import type {Context} from 'node:vm';
export declare const repositoryRoot: string;
export declare const hotelBuildOptions: Readonly<{bundle: true; platform: 'browser'; format: 'iife'; target: 'chrome120'; logLevel: 'silent'; absWorkingDir: string}>;
export declare const packagedInjections: Readonly<{file: 'hotel-injections.js'; source: string; global: 'hotelPrimitiveInjections'; maxBytes: number}>;
export declare function bundleHotelScript(entry: string | {contents: string; resolveDir: string; sourcefile?: string; loader?: 'js' | 'ts'}): {text: string; inputs: string[]};
export declare function loadHotelScript(realm: Context, text: string, filename?: string): void;
