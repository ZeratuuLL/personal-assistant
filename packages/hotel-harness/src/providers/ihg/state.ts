import { createIhgState } from '../../../../hotel-state/src/ihg.js';
import { HotelError } from '../../errors.js';
export { type IhgRoute as Route } from '../../../../hotel-state/src/ihg.js';
const ihgState = createIhgState(code => new HotelError(code));
// Route and connection provenance only. A legacy account binding file is never read.
export const { writeIhgRoute, fingerprint } = ihgState;
