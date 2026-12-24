import { BridgeError } from '../../browser-extension/src/errors.js';
import { ConnectorError } from './connector/client.js';
import { PrimitiveError } from '../../browser-extension/src/primitives/client.js';
import { attachConnectorStep,boundaryStep } from './connector/diagnostics.js';
import { HotelError } from './errors.js';
export { mapError as hotelBrowserError };
const connectorCodes:Record<string,HotelError['code']>={'epoch-unknown':'HOTEL_BROWSER_CONNECTION_REQUIRED','update-required':'HOTEL_BROWSER_UPDATE_REQUIRED','pairing-required':'HOTEL_BROWSER_UPDATE_REQUIRED','pin-mismatch':'HOTEL_BROWSER_UPDATE_REQUIRED','admission-timeout':'HOTEL_BROWSER_CONNECTION_REQUIRED','permission-required':'HOTEL_BROWSER_PERMISSION_REQUIRED','cancelled':'LOGIN_CANCELLED','network-error':'NETWORK_ERROR','rate-limited':'ACCESS_DENIED','access-denied':'ACCESS_DENIED','cleanup-unconfirmed':'HOTEL_CLEANUP_FAILED','retained-resource-unresolved':'HOTEL_CLEANUP_FAILED'};
/** Connector failures keep their fixed codes; everything else maps as before. A failure that crossed a
 * recorded local connector boundary also carries its closed step beside the error (B5-2). */
export function mapConnectorError(error:unknown):HotelError {
 if(error instanceof ConnectorError){
  const step=boundaryStep(error,error.code);
  if(error.code==='timeout')return attachConnectorStep(new HotelError('HOTEL_SEARCH_TIMEOUT'),step);
  // Connected but not admitted is not a connection problem (diagnostics.ts phase labels).
  if(error.code==='admission-timeout'&&step==='connector-admission-admission-timeout')return attachConnectorStep(new HotelError('HOTEL_BROWSER_ADMISSION_TIMEOUT',error.code),step);
  const code=connectorCodes[error.code];
  return attachConnectorStep(code?new HotelError(code,error.code):new HotelError('UNEXPECTED_RESPONSE',error.code),step);
 }
 // A lost extension connection (a grant command's `epoch-lost`), as Hilton already reports it.
 if(error instanceof PrimitiveError&&error.connectionLost)return attachConnectorStep(new HotelError('HOTEL_BROWSER_CONNECTION_REQUIRED',error.code),boundaryStep(error));
 const mapped=mapError(error);
 return mapped===error?attachConnectorStep(mapped,boundaryStep(error)):mapped;
}

function mapError(error:unknown):HotelError {
 if(error instanceof HotelError)return error;
 if(error&&typeof error==='object'&&'code' in error&&['EPERM','EACCES'].includes(String(error.code)))return new HotelError('HOTEL_LOCAL_ACCESS_DENIED');
 if(error instanceof BridgeError){
  if(error.code==='BRIDGE_SETUP_REQUIRED')return new HotelError('HOTEL_BROWSER_SETUP_REQUIRED');
  if(error.code==='BRIDGE_BUILD_REQUIRED')return new HotelError('HOTEL_BROWSER_BUILD_REQUIRED');
  return new HotelError('HOTEL_BROWSER_STATE_INVALID');
 }
 return new HotelError('BROWSER_ERROR');
}
