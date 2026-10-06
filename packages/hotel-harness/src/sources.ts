// Independent of adapters and browser/session code: safe for the sealed worker.
export const hotelSourceCatalog = {
  ihg: {name: 'IHG Hotels & Resorts', label: 'IHG'},
  hilton: {name: 'Hilton', label: 'Hilton'},
  marriott: {name: 'Marriott', label: 'Marriott'},
} as const;
export type HotelSource = keyof typeof hotelSourceCatalog;
export function isHotelSource(value: unknown): value is HotelSource {
  return typeof value === 'string' && Object.hasOwn(hotelSourceCatalog, value);
}
