import vm from 'node:vm';
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';

/** Serialize exactly as Chrome receives an injected function, without its module closure. */
export function serializeHotelPage(entry: URL, name: string): string {
    const bundle = buildSync({
        entryPoints: [fileURLToPath(entry)],
        bundle: true,
        write: false,
        platform: 'browser',
        format: 'iife',
        target: 'chrome120',
        keepNames: false,
        globalName: 'kernel',
        logLevel: 'silent',
    });
    const context = vm.createContext({});
    vm.runInContext(bundle.outputFiles[0]!.text, context);
    return vm.runInContext(`kernel.${name}.toString()`, context) as string;
}
