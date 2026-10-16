import { createMarriottState } from '../../../../hotel-state/src/marriott.js';
import { hotelBrowserError, readHotelConnection } from '../../browser-connection.js';
import { HotelError } from '../../errors.js';
import { Sessions, validate } from '../../session.js';
export { marriottPublicRouteName, type MarriottPublicRoute } from '../../../../hotel-state/src/marriott.js';
export const marriottState = createMarriottState(code => new HotelError(code));
export function readMarriottPublicRoute(profile: string, sessions = new Sessions()) {
    validate('marriott', profile);
    return marriottState.readMarriottPublicRoute(sessions.directory('marriott', profile), profile);
}
export async function setupMarriottPublicRoute(profile: string, transportSource: string | undefined, transportProfile: string | undefined, sessions = new Sessions()): Promise<string> {
    validate('marriott', profile);
    validate(transportSource, transportProfile);
    if (transportSource !== 'hilton')
        throw new HotelError('HOTEL_BROWSER_UNSUPPORTED');
    try {
        // Validate the already-installed transport directly.
        readHotelConnection(sessions.directory('hilton', transportProfile), 'hilton', transportProfile);
        await sessions.locked('hilton', transportProfile, async (directory) => { readHotelConnection(directory, 'hilton', transportProfile); });
        await sessions.locked('marriott', profile, async (directory) => {
            marriottState.writeMarriottRoute(directory, { version: 1, source: 'marriott', profile, transport: { source: 'hilton', profile: transportProfile } });
        });
        return `Marriott ${profile} uses the existing ordinary Chrome installation ${transportSource}/${transportProfile}. Allow the Hotels extension access to www.marriott.com and keep that Chrome profile running. Route configured; extension code is unchanged. Searches use whichever Marriott session is signed in to that Chrome profile; run hotel auth check --source marriott --profile ${profile} to verify it.`;
    }
    catch (e) {
        throw hotelBrowserError(e);
    }
}
