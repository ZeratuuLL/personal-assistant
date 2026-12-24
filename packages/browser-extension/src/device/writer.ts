/** The joint installation's device writer is `joint.ts`, re-exported below for its callers,
 * with the two types it shares with them. The pre-joint device writer that lived here is removed.
 *
 * The side-effect imports below keep the signed worker bundle byte-identical: esbuild emits one
 * module-initialisation call per import of this module, in this order. Remove them with the next
 * worker release. */
import '../errors.js';
import '../flight/bridge-config.js';
import '../flight/lanes-config.js';
import '../../../flight-transport/src/lane-sources.js';
import '../install.js';
import './errors.js';
import './release.js';
import './state.js';
import '../installation-target.js';
export {prepareJointDevice, beginJointDeviceUpdate, syncJointDevice, completeJointDevice, assertCompletedJointDevice, completedJointDeviceStamp, readCompletedJointDevice, readJointDeviceForProtection, type JointDeviceUpdate} from './joint.js';

/** The hotel configuration the hotel connector mirrors from its private staging. `transient`
 * names (pairing files) are registered in the journal before they are written, like every
 * other file, and removed by the next mirror that omits them. */
export interface HotelMirror {
  /** Opaque owner persisted by the hotel installer before its first device call. */
  owner: string;
  /** Null claims an unowned device; the same owner may retry its own claim. */
  expectedOwner: string | null;
  configuration: ReadonlyMap<string, string>; transient?: readonly string[];
}
export interface DeviceResult {
  created: boolean; migrated: boolean; changed: boolean;
  extension: string; extensionId: string;
  /** Null after restoring a legacy tree, which has no recorded build. */
  release: string | null; build: string | null;
  /** The private copy of the replaced tree, when one was taken. */
  backup: string | null;
}
