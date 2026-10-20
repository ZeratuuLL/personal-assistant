/** Page-safe constants for the installation-only pairing ingress (Ruling 5 Q1).
 * This module has no imports on purpose: the installation page bundles only this
 * file and `installation-page.ts`, so it can never reach identity, pin, crypto or
 * `hotelInstallationIdV1` storage code (Ruling 6 security re-review). */
export const installationPagePath = 'install.html';
export const installationPortName = 'hotels-installation-v1';
export const installationSocketPath = '/hotels-installation-v1';
/** Per-installation configuration (config.js treatment): excluded from the artifact
 * digest, never in the release artifact, written/re-protected/removed only by the
 * deliberate installer. The page reads only the listener file (port); the
 * capability file is read only by the connector service worker. */
export const installationListenerFile = 'installation-listener.json';
export const installationCapabilityFile = 'installation-capability.json';
export const installationConfigFiles = [installationListenerFile, installationCapabilityFile] as const;
export const installationFrameBytes = 16384;
export const installationConfigBytes = 4096;
/** Each ingress exchange expires within 60 s and is never renewed. */
export const installationExchangeMs = 60000;
