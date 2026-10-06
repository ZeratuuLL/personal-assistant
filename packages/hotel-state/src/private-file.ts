import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
export type StateErrorCode = 'HOTEL_BROWSER_STATE_INVALID' | 'HOTEL_BROWSER_UNSUPPORTED' | 'HOTEL_ACCOUNT_CONNECT_REQUIRED' | 'IHG_ORDINARY_ROUTE_REQUIRED' | 'MARRIOTT_PUBLIC_ROUTE_REQUIRED' | 'INVALID_INPUT' | 'PROFILE_ALREADY_EXISTS';
export type StateErrorFactory = (code: StateErrorCode) => Error;
export const stateError: StateErrorFactory = code => new Error(code);
// Caller owns locks and error classification. Preserve atomic replacement versus
// write-once hard-link publication, and never follow a destination symlink.
export function writePrivate(file: string, value: unknown, invalid: () => never, once = false, onWriteError?: (cause: unknown) => never): void {
    if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink())
        invalid();
    const temporary = file + '.' + randomBytes(12).toString('hex');
    try {
        fs.writeFileSync(temporary, JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o600 });
        if (once)
            fs.linkSync(temporary, file);
        else
            fs.renameSync(temporary, file);
    }
    catch (cause) {
        if (onWriteError)
            onWriteError(cause);
        throw cause;
    }
    finally {
        fs.rmSync(temporary, { force: true });
    }
}
