/** 0.3 room cards were read as one row per visible public text node. The
 * connector exports element text instead (descendant text concatenated and
 * whitespace-collapsed), one row per selected element in document order. With
 * every element of the card selected (`*`), the text-node rows are rebuilt
 * here: each element's text is matched inside its nearest open ancestor; the
 * text around matched children is that ancestor's own text; leaves keep their
 * whole text. Bounds and private-row omission are the 0.3 ones. */
export const roomRowLimit = 120, roomRowLength = 240, roomRowBytes = 6144;
const privateRow = /[\x00-\x1f\x7f]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|\d{7,}|account|profile|password|passcode|credential|username|e-?mail|authenticat|sign[\s_-]?(?:in|out)|log[\s_-]?(?:in|out)|[<>]|https?:\/\//i;

export function textNodeRows(elements: readonly string[]): string[] {
    const out: string[] = [], stack: {text: string; at: number}[] = [];
    const emit = (raw: string) => { const value = raw.replace(/\s+/g, ' ').trim(); if (value) out.push(value); };
    const close = () => { const top = stack.pop()!; emit(top.text.slice(top.at)); };
    for (const text of elements) {
        if (!text.trim()) continue;
        while (stack.length) {
            const top = stack[stack.length - 1]!, parent = stack[stack.length - 2];
            const at = top.text.indexOf(text, top.at);
            // An element whose text equals its open predecessor's whole remaining
            // text is either its only child (wrapper) or its equal-text sibling.
            // It is a sibling when the parent's remaining text starts with it again.
            const equalRemainder = at >= 0 && top.text.slice(top.at).trim() === text;
            const sibling = equalRemainder && top.at === 0 && !!parent && parent.text.slice(parent.at).trimStart().startsWith(text);
            if (at >= 0 && !sibling) { emit(top.text.slice(top.at, at)); top.at = at + text.length; break; }
            close();
        }
        stack.push({text, at: 0});
    }
    while (stack.length) close();
    return out;
}
export function boundedRoomRows(elements: readonly string[]): {rows: string[]; omitted: number} {
    const rows: string[] = [];
    let omitted = 0, bytes = 2;
    for (const row of textNodeRows(elements)) {
        if (row.length > roomRowLength || privateRow.test(row)) { omitted++; continue; }
        const size = new TextEncoder().encode(JSON.stringify(row)).length + 1;
        if (rows.length >= roomRowLimit || bytes + size > roomRowBytes) { omitted++; continue; }
        rows.push(row); bytes += size;
    }
    return {rows, omitted};
}
