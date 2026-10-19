import {ConnectorError} from '../../connector/client.js';
import {pageStepMs} from '../../connector/page-budget.js';
import {HotelError} from '../../errors.js';

/** Value-free records of where one Marriott search spent its time (failure diagnostics only). Every
 * string is a closed token from the code itself (step, stage, connector method and error code, page
 * status, unmet wait condition) and every number a bounded integer: no hotel name, price, URL, query
 * value or account data. The one exception is `page-view` (page-view.ts): the compact public page
 * text (title, headings, result count, alerts, test IDs) a not-ready results page 1 showed, read
 * through the generic `dom.read` channel. Recording never changes an outcome and never throws. */
export const marriottTraceSteps = ['stage', 'prepare', 'snapshot', 'shell-wait', 'page', 'enrich', 'call-failed', 'call-slow', 'shape', 'page-view', 'detail-view', 'end'] as const;
export type MarriottTraceStep = typeof marriottTraceSteps[number];
const tokenFields = ['name', 'outcome', 'method', 'code', 'unmet'] as const;
const countFields = ['ms', 'page', 'cards', 'shells', 'expected', 'priced', 'polls', 'scrolls'] as const;
export type MarriottTraceRecord = {step: MarriottTraceStep; at: number; over?: true; channel?: string; shape?: string; view?: string}
    & Partial<Record<typeof tokenFields[number], string>> & Partial<Record<typeof countFields[number], number>>;
type Input = Omit<MarriottTraceRecord, 'at' | 'over'>;
/** connector/reload.ts refusalChannelText: closed facts and validated key names only. */
const channelText = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_.>+-]{1,1600}$/.test(value);
/** page-shape.ts: space-separated closed tokens, counts and validated key names only. */
const shapeText = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_.+\/ -]{1,1600}$/.test(value);
/** page-view.ts: one line of public page text, bounded. */
const viewText = (value: unknown): value is string => typeof value === 'string' && /^[^\x00-\x1f\x7f]{1,1600}$/.test(value);

export const maxMarriottTraceRecords = 96;
/** A call slower than this (but still answered) is recorded. */
export const slowCallMs = 5000;
const records: MarriottTraceRecord[] = [];
let origin: number | undefined;
const token = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9._-]{0,47}$/.test(value);
const count = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e7;

/** Keeps a record of the closed shape; anything else is dropped. A wait over the 20 s page rule is
 * marked `over` (a failure per the page rule, recorded rather than silently absorbed). */
export function traceMarriott(input: Input): void {
    try {
        if (!(marriottTraceSteps as readonly string[]).includes(input.step)) return;
        const now = Date.now();
        origin ??= now;
        const record: MarriottTraceRecord = {step: input.step, at: now - origin};
        for (const field of tokenFields) if (token(input[field])) record[field] = input[field];
        for (const field of countFields) if (count(input[field])) record[field] = Math.round(input[field]!);
        if (channelText(input.channel)) record.channel = input.channel;
        if (shapeText(input.shape)) record.shape = input.shape;
        if (input.step === 'page-view' && viewText(input.view)) record.view = input.view;
        if ((record.ms ?? 0) > pageStepMs) record.over = true;
        records.push(record);
        if (records.length > maxMarriottTraceRecords) records.shift();
    } catch { /* diagnostics only */ }
}
/** The closed class of a thrown value: a connector or hotel code, else a fixed word. */
export function errorClass(error: unknown): string {
    if (error instanceof ConnectorError && token(error.code)) return error.code;
    if (error instanceof HotelError && token(error.code)) return error.code;
    if (error instanceof Error && error.name === 'MarriottBudgetStop') return 'result-budget';
    return 'other';
}
/** This process's records, oldest first. */
export const marriottTraceRecords = (): MarriottTraceRecord[] => records.map(record => ({...record}));
export function resetMarriottTrace(): void { records.length = 0; origin = undefined; }
const words = (r: MarriottTraceRecord): string => {
    const parts: string[] = [r.step];
    for (const field of ['name', 'outcome'] as const) if (r[field]) parts.push(r[field]!);
    if (r.method) parts.push(`${r.method}${r.code ? ' ' + r.code : ''}`); else if (r.code) parts.push(r.code);
    if (r.unmet) parts.push('unmet ' + r.unmet);
    if (r.page !== undefined) parts.push('p' + r.page);
    if (r.cards !== undefined) parts.push(`cards ${r.cards}${r.expected !== undefined ? '/' + r.expected : ''}`);
    if (r.shells) parts.push('shells ' + r.shells);
    if (r.priced !== undefined) parts.push('priced ' + r.priced);
    if (r.polls !== undefined) parts.push('polls ' + r.polls);
    if (r.ms !== undefined) parts.push(r.ms + 'ms');
    if (r.over) parts.push('OVER-20s');
    if (r.channel) parts.push('channel ' + r.channel);
    if (r.shape) parts.push(r.shape);
    if (r.view) parts.push(r.view);
    return `+${r.at} ${parts.join(' ')}`;
};
/** One stderr line when records exist (the latest 40, the rest stay in the diagnostic file). */
export function marriottTraceLines(): string[] {
    return records.length ? ['hotel-search-path marriott: ' + records.slice(-40).map(words).join('; ')] : [];
}
