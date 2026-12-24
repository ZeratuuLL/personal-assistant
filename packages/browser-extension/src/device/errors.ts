import {BridgeError, type BridgeCode} from '../errors.js';

/** Closed device-writer refusal set. Each keeps an existing bridge code for exit/status
 * handling and carries an actionable, value-free message. */
const reasons = {
  'invalid-input': ['INVALID_INPUT', 'The device update request is invalid. Nothing was changed.'],
  'release-invalid': ['BRIDGE_BUILD_REQUIRED', 'The extension release folder is missing or invalid. Rebuild the extension before setup. Existing state was preserved.'],
  'release-digest': ['BRIDGE_BUILD_REQUIRED', 'The extension release does not match its build digest. Rebuild the extension before setup. Existing state was preserved.'],
  'state-invalid': ['BRIDGE_STATE_INVALID', 'The saved connection state is invalid or unsafe. Existing state was preserved.'],
  'unrecognized': ['BRIDGE_STATE_INVALID', 'The extension folder is not a recognized installation, so nothing was changed. Inspect it before retrying.'],
  'altered': ['BRIDGE_STATE_INVALID', 'The installed extension or its recorded inventory was changed outside setup, so nothing further was changed. Inspect it before retrying.'],
  'transaction-invalid': ['BRIDGE_STATE_INVALID', 'An interrupted extension update cannot be resumed safely. Existing state was preserved for inspection.'],
  'hotel-attached': ['BRIDGE_STATE_INVALID', 'Hotels are attached to this extension, so browser setup cannot change its release or remove the hotel configuration. Run npm run hotel-connector -- upgrade instead. Existing state was preserved.'],
  'hotel-pairing-active': ['BRIDGE_STATE_INVALID', 'A hotel connector installation step is still in progress. Rerun the same npm run hotel-connector command to finish it. Existing state was preserved.'],
  'backup-invalid': ['BRIDGE_STATE_INVALID', 'The selected extension backup is missing, altered or belongs to another installation. Nothing was changed.'],
} as const satisfies Record<string, readonly [BridgeCode, string]>;
export type DeviceReason = keyof typeof reasons;

export class DeviceError extends BridgeError {
  constructor(readonly reason: DeviceReason) {
    super(reasons[reason][0]);
    this.message = reasons[reason][1];
  }
}
