/** The signed-out fallback's label, shared with flights and Expedia (flight-harness pricing.ts holds the
 * states, reasons, causes and the one plain sentence). Hotels add only the part fields. */
import {pricingNote, type PricingSession} from '../../flight-harness/src/pricing.js';
export {memberPricingUnavailable as serviceAccess, noProfile, pricingNote, signedIn, signInFailed, visitorRequested, type PricingSession, type SignInCause as PricingCause} from '../../flight-harness/src/pricing.js';
/** The part fields, as each list, hotel and rates part carries them. */
export const pricingFields=(session:PricingSession)=>{const note=pricingNote(session);return {pricing_session:{...session},...note?{pricing_note:note}:{}};};
