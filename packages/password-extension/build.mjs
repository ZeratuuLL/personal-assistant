/** `node build.mjs OUT` writes the complete extension folder OUT. The same sources give the same
 * bytes. `build.json` holds the build identity: the digest of all files, which is also compiled into
 * `worker.js` and which the running extension names in its hello and holds a pairing to.
 *
 * The installer then adds what belongs to one Mac: `connection.json`, `pairing.json`, and `key` in
 * the manifest, a public key made once per installation, from which Chrome derives the extension ID. */
import {buildSync} from 'esbuild';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const directory = path.dirname(fileURLToPath(import.meta.url)), source = name => path.join(directory, name);
// Not minified: Chrome sends the text of single functions into the page.
const bundle = (entry, options) => buildSync({entryPoints: [source(entry)], absWorkingDir: directory, bundle: true, platform: 'browser', format: 'iife', target: 'chrome137', logLevel: 'silent', write: false, ...options}).outputFiles[0].text;

/** The folder's files by name, and the build identity. */
export async function buildExtension() {
    const {sites} = await import('data:text/javascript,' + encodeURIComponent(bundle('src/protocol.ts', {format: 'esm'})));
    const manifest = {...JSON.parse(fs.readFileSync(source('manifest.json'), 'utf8')), host_permissions: Object.values(sites).flat().map(origin => origin + '/*')};
    const files = build => ({
        'manifest.json': JSON.stringify(manifest, null, 2) + '\n',
        'worker.js': bundle('src/worker.ts', {define: {passwordExtensionBuild: JSON.stringify(build)}}),
        'wake.html': fs.readFileSync(source('src/wake/wake.html'), 'utf8'),
        'wake.js': bundle('src/wake/wake.ts'),
        'listen.js': bundle('src/wake/listen.ts'),
    });
    const build = createHash('sha256').update(JSON.stringify(Object.entries(files('')))).digest('hex');
    return {build, files: {...files(build), 'build.json': JSON.stringify({version: 1, build}) + '\n'}};
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
    if (process.argv.length !== 3) throw new Error('usage: build.mjs OUT');
    const output = path.resolve(process.argv[2]), {build, files} = await buildExtension();
    fs.mkdirSync(output, {recursive: true});
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(output, name), text);
    console.log(build);
}
