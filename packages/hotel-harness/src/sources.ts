// Independent of adapters and browser/session code: safe for the sealed worker.
export const hotelSourceCatalog = {
  ihg: {name: 'IHG Hotels & Resorts', label: 'IHG'},
  hilton: {name: 'Hilton', label: 'Hilton'},
  marriott: {name: 'Marriott', label: 'Marriott'},
  hyatt: {name: 'Hyatt', label: 'Hyatt'},
} as const;
export type HotelSource = keyof typeof hotelSourceCatalog;
export const hyattPublicCapabilities='ordinary-Chrome USD cash and World of Hyatt points; cash for 1–2 identical rooms, points room quotes for one room only, 1–4 adults per room, no children; two-room cash stay amounts derived from provider per-room summaries, card/list units unverified; automatic bounded room quotes for one matching hotel when supported; source cancellation and itemized taxes-and-fees retained; mandatory-charge completeness and member-rate eligibility unverified; mixed and other occupancy unsupported; ordinary search requires selected-account proof before and after retrieval with session-first saved-credential recovery; live authenticated acceptance pending';
export function isHotelSource(value: unknown): value is HotelSource {
  return typeof value === 'string' && Object.hasOwn(hotelSourceCatalog, value);
}
