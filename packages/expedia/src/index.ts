// The Expedia source as the flight and hotel harnesses use it.

export {
  checkAccess,
  ExpediaAccessError,
  failureKind,
  searchFlights,
  searchStays,
  mailboxSignInLine,
  soleProfile,
  type AccessFailureKind,
  type AccessFailureReason,
  type AccessOptions,
  type AccessStage,
} from "./access.js";
export { enrollContact } from "./enroll.js";
export { ExpediaError } from "./errors.js";
export type { SearchFlightsRequest, SearchFlightsResponse, SearchStaysRequest, SearchStaysResponse } from "./types.js";
