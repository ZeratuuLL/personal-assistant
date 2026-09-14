// Private Firefox protocol addition; the Chrome wire contract remains unchanged.
export type FirefoxRuntimeMode = 'headed' | 'headless';
export const firefoxModeCapability = 'firefox-runtime-mode-v1';
export function validFirefoxMode(value: unknown): value is FirefoxRuntimeMode {
 return value === 'headed' || value === 'headless';
}
export function firefoxModeAllows(mode: FirefoxRuntimeMode, request: {action: string; source: string}): boolean {
 // Only the live-proven Delta DOM operation (including its passive account check)
 // may run headless. All human/credential paths retain their headed lifecycle.
 return mode === 'headless' ? request.action === 'delta-dom-search' && request.source === 'delta' : request.action !== 'delta-dom-search';
}
