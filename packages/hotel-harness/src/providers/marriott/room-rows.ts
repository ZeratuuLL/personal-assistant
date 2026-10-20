/** One room card's canonical rows (connector-rooms.ts): every rate of the card, so the bounds hold a
 * full card (live 2026-10-20 cards list up to about ten rates). */
export const marriottRoomRowLimit = 200, marriottRoomRowLength = 240, marriottRoomRowBytes = 16384, marriottRoomExpandMs = 8000;
/** Room cards read per room page and mode. */
export const marriottRoomCardLimit = 24;
export function validMarriottRoomName(v: unknown): v is string | null { return v === null || typeof v === 'string' && v.length > 0 && v.length <= 160 && !/[\x00-\x1f\x7f]/.test(v); }
export function validMarriottRoomRows(rows: unknown): rows is string[] {
    return Array.isArray(rows) && rows.length <= marriottRoomRowLimit && rows.every(row => typeof row === 'string' && row.length > 0 && row.length <= marriottRoomRowLength && !/[\x00-\x1f\x7f]/.test(row)) && new TextEncoder().encode(JSON.stringify(rows)).length <= marriottRoomRowBytes;
}
