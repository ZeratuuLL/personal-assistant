/** Fixed installer result codes. Errors carry no absolute paths, bytes or secrets; the
 * foreign-entry refusal includes only the offending directory-entry name for recovery. */
import {BridgeError} from '../../../errors.js';

export const releaseErrorCodes = [
    'invalid-input', 'setup-required', 'installation-present', 'state-invalid', 'transition-invalid',
    'transition-active', 'transition-phase', 'busy', 'verification-failed', 'install-lock-stale', 'extension-foreign-entry',
] as const;
export type ReleaseErrorCode = typeof releaseErrorCodes[number];
export class ReleaseError extends Error {
    constructor(readonly code: ReleaseErrorCode, entry?: string) {
        super(code === 'install-lock-stale'
            ? 'install-lock-stale: An operator must confirm that no 0.3 command is running, then remove .extension-install-lock manually.'
            : code === 'extension-foreign-entry'
                ? 'extension-foreign-entry: Remove unsupported extension entry ' + JSON.stringify(entry ?? '') + ' manually before retrying.'
            : code);
    }
}
/** Translate a shared-installer helper failure to a fixed installer code. */
export function releaseError(error: unknown): ReleaseError {
    if (error instanceof ReleaseError) return error;
    if (error instanceof BridgeError) {
        if (error.code === 'PROFILE_BUSY') return new ReleaseError('busy');
        if (error.code === 'BRIDGE_SETUP_REQUIRED') return new ReleaseError('setup-required');
        if (error.code === 'INVALID_INPUT') return new ReleaseError('invalid-input');
    }
    return new ReleaseError('state-invalid');
}
