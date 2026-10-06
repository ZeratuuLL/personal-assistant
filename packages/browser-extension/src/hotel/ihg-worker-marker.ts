import {ihgAccountVersion} from './protocol.js';

// Leaf consumer of the IHG account protocol version; nothing imports it back.
// The signed worker manifest's additive `hotelIhgAccount` must equal this
// exactly, so a worker built against an older IHG account protocol is refused
// before the Keychain accessor runs. `hotelIhgRecovery` and every key the stable
// accessor reads stay unchanged.
export const ihgWorkerExtensionMarker=`ihg-account-${ihgAccountVersion}`;
