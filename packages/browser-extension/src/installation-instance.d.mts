export interface InstallationInstance {
  readonly id: 'installed' | 'test';
  /** Name in the built manifest and in chrome://extensions. */
  readonly extensionName: string;
  /** Folder names under the Application Support folder of Personal Assistant. */
  readonly deviceFolder: string;
  readonly pinFolder: string;
  /** Folder name inside `hotels/<profile>/`. */
  readonly hotelFolder: string;
}
export const installationInstances: Readonly<{installed: InstallationInstance; test: InstallationInstance}>;
/** Move this process to the test installation. Throws once {@link installationInstance} was read. */
export function selectTestInstance(): void;
/** The installation this process works on: `installed` unless the test one was selected. */
export function installationInstance(): InstallationInstance;
