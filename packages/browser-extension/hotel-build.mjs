// Shared production build helper for the extension (C1b-1). build-hotel.mjs
// builds every hotel-bundle.json script through bundleHotelScript. One option
// set, no minify and no keepNames: both rewrite injected function text.
import {buildSync} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {jointExtensionRelease} from './src/installation-name.mjs';

/** Build paths (and esbuild's path comments) are relative to the repository root, whatever the caller's cwd. */
export const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** The only options a shipped Hotels script is built with. */
export const hotelBuildOptions = Object.freeze({bundle: true, platform: 'browser', format: 'iife', target: 'chrome120', logLevel: 'silent', absWorkingDir: repositoryRoot});

/**
 * Bundle one script exactly as it ships. `entry` is a file path, or
 * `{contents, resolveDir, sourcefile, loader}` for an in-memory module (tests).
 * Returns the text and the metafile inputs
 * as absolute paths.
 */
export function bundleHotelScript(entry, profile) {
    if (profile !== undefined && (!profile || profile.installation !== 'joint' || Object.keys(profile).join() !== 'installation')) throw new Error('Invalid build profile');
    const input = typeof entry === 'string' ? {entryPoints: [entry]} : {stdin: {loader: 'js', ...entry}};
    const result = buildSync({...hotelBuildOptions, ...input, ...(profile ? {define: {__PA_CONNECTOR_RELEASE__: JSON.stringify(jointExtensionRelease)}} : {}), write: false, metafile: true});
    return {text: result.outputFiles[0].text, inputs: Object.keys(result.metafile.inputs).map(file => file === '<stdin>' ? file : path.resolve(repositoryRoot, file))};
}
