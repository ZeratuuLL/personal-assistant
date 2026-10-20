// An unsigned worker bundle laid out exactly as
// packages/credential-accessor/scripts/build-install.sh packages
// PersonalAssistantWorker.app: Contents/MacOS/node (a copy of this Node),
// Contents/Info.plist, and Contents/Resources/worker/ holding the worker
// directory (entry.js, package.json, manifest.json, node_modules/ws). No shebang
// or launcher is added; the installer must run the bundle's Node on entry.js.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {build, type BuildOptions} from 'esbuild';

const repository = path.resolve(import.meta.dirname, '../../../..');

/** `entry` is either synthetic worker source or the real worker entry (with
 * Playwright aliased to `playwright`). Returns the bundle and entry.js digest. */
export async function workerBundle(directory: string, entry: {source: string} | {real: true; playwright: string}): Promise<{bundle: string; entrySha256: string}> {
    const bundle = path.join(directory, 'PersonalAssistantWorker.app');
    const macos = path.join(bundle, 'Contents', 'MacOS'), worker = path.join(bundle, 'Contents', 'Resources', 'worker');
    fs.mkdirSync(macos, {recursive: true}); fs.mkdirSync(worker, {recursive: true});
    fs.copyFileSync(fs.realpathSync(process.execPath), path.join(macos, 'node'), fs.constants.COPYFILE_FICLONE);
    fs.chmodSync(path.join(macos, 'node'), 0o755);
    fs.copyFileSync(path.join(repository, 'packages/credential-accessor/Worker-Info.plist.template'), path.join(bundle, 'Contents', 'Info.plist'));
    // As packages/credential-worker/build.mjs: one ESM entry.js, ws kept external.
    const common: BuildOptions = {outfile: path.join(worker, 'entry.js'), bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent', external: ['ws']};
    if ('real' in entry) await build({...common, entryPoints: [path.join(repository, 'packages/credential-worker/src/entry.ts')], alias: {'playwright-core': entry.playwright}});
    else await build({...common, stdin: {contents: entry.source, resolveDir: repository, sourcefile: 'synthetic-worker.ts', loader: 'ts'}});
    fs.writeFileSync(path.join(worker, 'package.json'), JSON.stringify({type: 'module', private: true}));
    fs.writeFileSync(path.join(worker, 'manifest.json'), JSON.stringify({sources: ['hilton', 'ihg', 'marriott'], hotelCredentialChannel: 1, accessorProtocol: {minimum: 3, maximum: 3}}));
    fs.cpSync(path.join(repository, 'node_modules', 'ws'), path.join(worker, 'node_modules', 'ws'), {recursive: true, dereference: true});
    return {bundle, entrySha256: createHash('sha256').update(fs.readFileSync(path.join(worker, 'entry.js'))).digest('hex')};
}

/** Rule 11 forbids signing, so tests inject this model of codesign's seal check: it
 * records every file of the bundle now and refuses any later change to any of them. */
export function modelSealVerifier(bundle: string): (bundle: string) => Promise<void> {
    const seal = (root: string) => {
        const hash = createHash('sha256');
        const walk = (directory: string) => {
            for (const name of fs.readdirSync(directory).sort()) {
                const file = path.join(directory, name), stat = fs.lstatSync(file);
                hash.update(path.relative(root, file) + '\0');
                if (stat.isDirectory()) walk(file);
                else hash.update(stat.isSymbolicLink() ? 'link:' + fs.readlinkSync(file) : fs.readFileSync(file));
            }
        };
        walk(root);
        return hash.digest('hex');
    };
    const sealed = seal(bundle);
    return async candidate => { if (candidate !== bundle || seal(candidate) !== sealed) throw new Error('seal broken'); };
}
