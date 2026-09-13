import type {HotelAdapter} from './provider.js';
import {hiltonSessionState,readHiltonIdentity,hiltonLoginURL} from '../hilton-session.js';
import {HotelError} from '../errors.js';
// Authentication is implemented first. Pricing remains explicitly unavailable
// until its live site contract is verified; enrollment is not search acceptance.
export const hiltonAdapter:HotelAdapter={id:'hilton',homeURL:hiltonLoginURL,loginURL:hiltonLoginURL,
 sessionState:hiltonSessionState,readIdentity:readHiltonIdentity,
 async search(){throw new HotelError('PROVIDER_UNAVAILABLE');},
 async loadRooms(){throw new HotelError('PROVIDER_UNAVAILABLE');},
};
