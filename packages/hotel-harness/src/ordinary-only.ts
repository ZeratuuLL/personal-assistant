import {HotelError} from './errors.js';

// Temporary migration boundary, not a supported alternative browser mode.
// Keep deprecated callers from touching saved profiles or launching Chrome.
export function refuseManagedHotelBrowser(step:string):void {
 throw new HotelError('HOTEL_ORDINARY_BROWSER_REQUIRED',step);
}
