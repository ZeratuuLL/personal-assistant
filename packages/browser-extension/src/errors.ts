export const messages = {
  INVALID_INPUT: 'Select a supported source and profile. Use browser --help for usage.',
  BRIDGE_SETUP_REQUIRED: 'Run browser setup on this device first. Existing state was preserved.',
  BRIDGE_MIGRATION_REQUIRED: 'Multiple legacy extensions exist. Select the existing installation with browser setup --source SOURCE --profile NAME, using the names in its saved directory. Existing state was preserved.',
  BRIDGE_STATE_INVALID: 'The saved connection state is invalid or unsafe. Existing state was preserved.',
  BRIDGE_BUILD_REQUIRED: 'Build the repository extension with build:browser-extension before setup.',
  BRIDGE_STATE_IN_REPOSITORY: 'Connection secrets must be outside Git. Select a private location with --state-dir.',
  EXTENSION_OPERATION_TIMEOUT: 'Chrome connected, but the requested operation did not finish before its deadline. Inspect the diagnostic before retrying.',
  BRIDGE_PORT_BUSY: 'This connection is already in use. Wait for its current operation to finish.',
  BROWSER_CONNECTION_REQUIRED: 'Chrome did not connect in time. Ensure Chrome is running with the Personal Assistant extension enabled.',
  PROFILE_BUSY: 'Another live browser or command is using this connection.',
  EXTENSION_RELOAD_REQUIRED: 'The installed extension uses a different protocol or capability set. Reload it in Chrome Extensions.',
  BRIDGE_BINDING_MISMATCH: 'The connecting extension does not match the selected source and profile.',
  UNEXPECTED_RESPONSE: 'The extension returned an invalid result. No received data was printed.',
  SITE_CHANGED: 'The extension could not complete its fixed operation.',
  CANCELLED: 'The background operation was cancelled.',
} as const;
export type BridgeCode = keyof typeof messages;
export class BridgeError extends Error {
  constructor(public readonly code: BridgeCode) { super(messages[code]); }
}
export function bridgeError(error: unknown): BridgeError {
  return error instanceof BridgeError ? error : new BridgeError('SITE_CHANGED');
}
