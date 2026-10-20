// Shared production build and loading helper for the Hotels extension
// (C1b-1, Ruling 7). build-hotel.mjs builds every hotel-bundle.json script
// through bundleHotelScript, and the generator and acceptance harness build and
// load the packaged injections script through the same functions. One option
// set, no minify and no keepNames: both rewrite injected function text.
import {buildSync} from 'esbuild';
import vm from 'node:vm';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

/** Build paths (and esbuild's path comments) are relative to the repository root, whatever the caller's cwd. */
export const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** The only options a shipped Hotels script is built with. */
export const hotelBuildOptions = Object.freeze({bundle: true, platform: 'browser', format: 'iife', target: 'chrome120', logLevel: 'silent', absWorkingDir: repositoryRoot});

/** The separately packaged injections script (Ruling 7 item 5): one flat file
 * name, built from the generated module alone, loaded by the worker with one
 * synchronous importScripts. It defines one frozen, non-writable worker-global. */
export const packagedInjections = Object.freeze({
    file: 'hotel-injections.js',
    source: 'src/hotel/connector/primitives/generated/injections.mjs',
    global: 'hotelPrimitiveInjections',
    maxBytes: 2 * 1024 * 1024,
});

/**
 * Bundle one script exactly as it ships. `entry` is a file path, or
 * `{contents, resolveDir, sourcefile, loader}` for an in-memory module (tests and
 * the generator's whole-module check). Returns the text and the metafile inputs
 * as absolute paths.
 */
export function bundleHotelScript(entry) {
    const input = typeof entry === 'string' ? {entryPoints: [entry]} : {stdin: {loader: 'js', ...entry}};
    const result = buildSync({...hotelBuildOptions, ...input, write: false, metafile: true});
    return {text: result.outputFiles[0].text, inputs: Object.keys(result.metafile.inputs).map(file => file === '<stdin>' ? file : path.resolve(repositoryRoot, file))};
}

/** Evaluate a packaged script as a classic script in `realm`'s global scope, as
 * a service worker's synchronous importScripts does. */
export function loadHotelScript(realm, text, filename = packagedInjections.file) {
    vm.runInContext(text, realm, {filename});
}
