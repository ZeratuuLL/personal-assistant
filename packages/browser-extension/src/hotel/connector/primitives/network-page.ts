/** Facade (C1b-4): the legacy module path and export. The Hilton login
 * observer lives in capture/hilton.ts (map 3.4); this re-export keeps its
 * serialized text and name, which the generator takes from that lane file. */
export {hotelNetworkObservation, type NetworkRequest, type NetworkReply} from './capture/hilton.js';
