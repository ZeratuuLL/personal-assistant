// Types for hotel-build.mjs.
export declare const repositoryRoot: string;
export declare const hotelBuildOptions: Readonly<{bundle: true; platform: 'browser'; format: 'iife'; target: 'chrome120'; logLevel: 'silent'; absWorkingDir: string}>;
export interface HotelBuildProfile {installation: 'joint'}
export declare function bundleHotelScript(entry: string | {contents: string; resolveDir: string; sourcefile?: string; loader?: 'js' | 'ts'}, profile?: HotelBuildProfile): {text: string; inputs: string[]};
