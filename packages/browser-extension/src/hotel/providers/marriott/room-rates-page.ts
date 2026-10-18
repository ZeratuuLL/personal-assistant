export const marriottRoomRowLimit = 120, marriottRoomRowLength = 240, marriottRoomRowBytes = 6144, marriottRoomExpandMs = 8000;
export function validMarriottRoomName(v: unknown): v is string | null { return v === null || typeof v === 'string' && v.length > 0 && v.length <= 160 && !/[\x00-\x1f\x7f]/.test(v); }
export function validMarriottRoomRows(rows: unknown): rows is string[] {
    return Array.isArray(rows) && rows.length <= marriottRoomRowLimit && rows.every(row => typeof row === 'string' && row.length > 0 && row.length <= marriottRoomRowLength && !/[\x00-\x1f\x7f]/.test(row)) && new TextEncoder().encode(JSON.stringify(rows)).length <= marriottRoomRowBytes;
}
