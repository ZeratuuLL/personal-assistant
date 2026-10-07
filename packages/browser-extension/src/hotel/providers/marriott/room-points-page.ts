// The verified hotel's public room page in the site's own points mode, one mode per
// injection. `inspect` only reads; `select-points` clicks the unique public
// `useRewardsPoints` checkbox once and only while it is unchecked; `submit-points` clicks
// the search form's one native submit control once and only while the box is checked:
// "Update Search" (data-testid shop-FindBtn, as on the results page) or the room page's
// structurally bound "Update"; `open-search` clicks the header's one
// native "Edit" control (outside every bounded room card) once to open that search form,
// never typing into or changing any date, guest or destination field; `read` observes one
// named reward room card, clicking its "View Rates" once or, when the card is already open
// ("Hide Rates"), clicking nothing. A checked box proves the control mode only: card text
// is evidence for a later parser, never a reward price. The shared kernel retains a
// separate points policy: it never clicks the tax checkbox, Select, Reserve or Book.
import { validMarriottRoomRows } from './room-rates-page.js';
export type MarriottRoomPointsMode = 'inspect' | 'open-search' | 'select-points' | 'submit-points' | 'read';
export type MarriottRoomPointsFailure = 'header-mismatch' | 'points-control-unverified' | 'points-mode-active' | 'points-mode-unverified' | 'room-missing' | 'room-replaced' | 'context-changed';
// `form`: exactly one qualifying visible public submit control of the search form is present.
export type MarriottRoomPointsPageResult = {
    outcome: 'ready';
    points: boolean;
    form: boolean;
} | {
    outcome: 'issued' | 'not-needed';
} | {
    outcome: 'rows';
    change: 'changed' | 'unchanged' | 'unstable';
    room: string;
    match: 'cash-room' | 'other-room';
    open: 'expanded' | 'already-open';
    rows: string[];
    omitted: number;
} | {
    outcome: MarriottRoomPointsFailure;
};
const failures: MarriottRoomPointsFailure[] = ['header-mismatch', 'points-control-unverified', 'points-mode-active', 'points-mode-unverified', 'room-missing', 'room-replaced', 'context-changed'];
export function validMarriottRoomPointsName(v: unknown): v is string { return typeof v === 'string' && v.length > 0 && v.length <= 160 && !/[\x00-\x1f\x7f]/.test(v); }
export function validMarriottRoomPointsPageResult(value: unknown, mode: MarriottRoomPointsMode): value is MarriottRoomPointsPageResult {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return false;
    const v = value as Record<string, unknown>, keys = Object.keys(v).sort().join(',');
    if (failures.includes(v.outcome as MarriottRoomPointsFailure))
        return keys === 'outcome';
    if (mode === 'inspect')
        return v.outcome === 'ready' && keys === 'form,outcome,points' && typeof v.points === 'boolean' && typeof v.form === 'boolean';
    if (mode === 'open-search')
        return ['issued', 'not-needed'].includes(String(v.outcome)) && keys === 'outcome';
    if (mode === 'select-points' || mode === 'submit-points')
        return v.outcome === 'issued' && keys === 'outcome';
    return v.outcome === 'rows' && keys === 'change,match,omitted,open,outcome,room,rows' && ['changed', 'unchanged', 'unstable'].includes(String(v.change)) && ['cash-room', 'other-room'].includes(String(v.match)) && ['expanded', 'already-open'].includes(String(v.open)) && validMarriottRoomPointsName(v.room) && validMarriottRoomRows(v.rows) && Number.isSafeInteger(v.omitted) && Number(v.omitted) >= 0 && Number(v.omitted) <= 10000;
}
