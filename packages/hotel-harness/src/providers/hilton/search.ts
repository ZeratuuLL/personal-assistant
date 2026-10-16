import { HotelError } from '../../errors.js';
import type { HotelQuery } from '../../types.js';

import type { HiltonProfilePriceResult as HiltonPriceResult } from '../../../../browser-extension/src/hotel/providers/hilton/protocol.js';
export function hiltonPriceFailureStep(raw:Pick<HiltonPriceResult,'phase'|'catalogProgress'|'catalogFailure'|'catalogLanding'|'accountStage'|'nativeFailure'|'status'|'resolvedDestination'>):string{
 return 'hilton-'+raw.phase+(raw.catalogProgress?'-'+raw.catalogProgress:'')+(raw.catalogFailure?'-'+raw.catalogFailure:'')+(raw.catalogLanding?'-landing-'+raw.catalogLanding:'')+(raw.accountStage?'-'+raw.accountStage:'')+(raw.nativeFailure?'-'+raw.nativeFailure.status+'-'+raw.nativeFailure.phase+(raw.nativeFailure.reason?'-'+raw.nativeFailure.reason:''):'')+(raw.status==='destination-unverified'&&raw.resolvedDestination?': '+raw.resolvedDestination:'');
}
export function assertHiltonQuerySupported(query:HotelQuery):void {
 if(query.source!=='hilton')throw new HotelError('INVALID_SEARCH');
 if(query.occupancy.length!==1||query.occupancy.some(room=>room.adults<1||room.adults>3||room.childAges.length))throw new HotelError('OCCUPANCY_UNSUPPORTED');
}
