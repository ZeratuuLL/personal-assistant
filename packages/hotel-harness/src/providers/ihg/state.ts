import { createIhgState } from '../../../../hotel-state/src/ihg.js';
import { HotelError } from '../../errors.js';
import { Sessions, validate } from '../../session.js';
export { ihgOrdinaryRouteName, type IhgRoute as Route } from '../../../../hotel-state/src/ihg.js';
const ihgState = createIhgState(code => new HotelError(code));
// Route and connection provenance only. A legacy account binding file is never read.
export const { writeIhgRoute, fingerprint } = ihgState;
const { readIhgOrdinaryRoute: readRoute } = ihgState;
export function readIhgOrdinaryRoute(profile: string, sessions = new Sessions()) {
    validate('ihg', profile);
    return readRoute(sessions.directory('ihg', profile), profile);
}
