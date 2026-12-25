/** Which installation of this extension the process works on. Both have the `joint` kind:
 * they are the same build under another name and other private folders, so they never share
 * state. Every process is on the installed one unless its entrypoint selects the test one. */
import {jointExtensionName} from './installation-name.mjs';

export const installationInstances = Object.freeze({
  installed: Object.freeze({
    id: 'installed',
    extensionName: jointExtensionName,
    deviceFolder: 'browser-bridge-joint',
    hotelFolder: '.hotel-browser-bridge-joint',
    pinFolder: 'hotel-credential-worker/joint',
  }),
  test: Object.freeze({
    id: 'test',
    extensionName: 'Personal Assistant Hidden Test',
    deviceFolder: 'browser-bridge-test',
    hotelFolder: '.hotel-browser-bridge-test',
    pinFolder: 'hidden-test/pin',
  }),
});

let instance = installationInstances.installed, read = false;

/** One way and once, before anything has asked for the instance: a process that already used
 * the installed folders can never move on to the test ones. */
export function selectTestInstance() {
  if (instance === installationInstances.test) return;
  if (read) throw new Error('The installation instance is already in use');
  instance = installationInstances.test;
}

/** Call it where the value is used, never while a module loads. */
export function installationInstance() {
  read = true;
  return instance;
}
