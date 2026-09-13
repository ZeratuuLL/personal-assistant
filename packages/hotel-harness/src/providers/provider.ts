import type {Page} from 'playwright-core';
import type {HotelSource} from '../sources.js';
import type {HotelQuery, HotelOption, HotelResult, RoomResult, SessionState} from '../types.js';

export interface HotelAdapter {
  readonly id: HotelSource;
  readonly homeURL: string;
  readonly loginURL: string;
  // Start response observation before navigation; retain only safe normalized
  // identity evidence and return cleanup. readIdentity must revalidate the page.
  observePage?(page: Page): () => void;
  sessionState(page: Page): Promise<SessionState>;
  readIdentity(page: Page): Promise<string | null>;
  search(page: Page, query: HotelQuery): Promise<HotelResult>;
  loadRooms(page: Page, query: HotelQuery, hotel: HotelOption, resolvedDestination: string): Promise<RoomResult>;
}
