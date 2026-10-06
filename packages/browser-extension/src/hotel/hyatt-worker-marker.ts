import {hyattAccountVersion} from './hyatt-account-protocol.js';
import {hyattRecoveryVersion} from './hyatt-recovery-protocol.js';
import {hyattBootstrapVersion} from './hyatt-bootstrap-protocol.js';

// Leaf consumer of the three Hyatt extension protocol versions; nothing imports
// it back. The signed worker manifest's `hotelHyattExtension` must equal this
// exactly, so a worker built against older extension versions is refused before
// the Keychain accessor runs (it would otherwise reach the new extension, fail
// its own version probe and misreport an extension reload). `hotelHyattRecovery`
// stays `ordinary-extension-v3`: the stable accessor checks that value for
// bootstrap capability and is unchanged.
export const hyattWorkerExtensionMarker=`hyatt-account-${hyattAccountVersion}-recovery-${hyattRecoveryVersion}-bootstrap-${hyattBootstrapVersion}`;
