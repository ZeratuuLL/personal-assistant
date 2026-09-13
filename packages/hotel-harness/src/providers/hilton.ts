import type {HotelAdapter} from './provider.js';
import {hiltonSessionState,readHiltonIdentity,hiltonLoginURL} from '../hilton-session.js';
import {searchHiltonPage,loadHiltonRooms} from '../hilton-search.js';
// Search navigation is observed; successful dated prices remain unverified and
// fail explicitly rather than returning directory lead rates as stay quotes.
export const hiltonAdapter:HotelAdapter={id:'hilton',homeURL:hiltonLoginURL,loginURL:hiltonLoginURL,
 sessionState:hiltonSessionState,readIdentity:readHiltonIdentity,
 search:searchHiltonPage,loadRooms:loadHiltonRooms,
};
