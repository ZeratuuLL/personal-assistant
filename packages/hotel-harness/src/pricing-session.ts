/** The signed-out fallback's label, shared with flights and Expedia (flight-harness pricing.ts holds the
 * states, reasons, causes and the one plain sentence). Hotels add only the part fields. */
import {pricingNote, type PricingSession} from '../../flight-harness/src/pricing.js';
export {memberPricingUnavailable as serviceAccess, noProfile, pricingNote, sessionLost, signedIn, signInFailed, visitorRequested, type PricingSession, type SignInCause as PricingCause} from '../../flight-harness/src/pricing.js';
/** The part fields, as each list, hotel and rates part carries them. */
/** `session` of a chain profile whose saved login the site refused, however the person's turn ended. */
export const savedLoginRefused=(session:PricingSession,source:string,profile:string):PricingSession=>({...session,...session.reason==='sign_in_failed'?{cause:'not_accepted' as const}:{},
 renew_saved_login:`npm run hotel -- auth enroll --source ${source} --profile ${profile}`});
export const pricingFields=(session:PricingSession)=>{const note=pricingNote(session);return {pricing_session:{...session},...note?{pricing_note:note}:{}};};
