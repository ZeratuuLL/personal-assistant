/** Readable evidence of a sign-in that did not succeed: one private JSON-lines file per tool call.
 *
 * The request trace (request-trace.ts) holds closed slugs and counts only. This file holds what a
 * person needs to say why a sign-in failed: the page's alert text, headings and button labels, its
 * address without query values, the HTTP status when known, and the sign-in steps traced since the
 * previous record, with their times. It sits beside the trace as `<call id>.sign-in.jsonl` (mode
 * 0600), so request_trace.py `prune` removes both after the same seven days.
 *
 * Everything written passes `redactPageText` or a closed form here, so no caller can skip it.
 * Callers pass visible alerts, headings and button labels only: never an input's value, a whole
 * page's text or a list of saved accounts. Writing never throws into the caller.
 *
 * What can still remain: a name, or a username without digits, written in lower case outside a
 * greeting, and a name that is itself one of the ordinary words below. */
import fs from 'node:fs';
import path from 'node:path';
import {callId, takeSignInSteps, traceDirectory} from './request-trace.js';

/** What the page shows. Each list holds one entry per visible element. */
export interface SignInPageFacts {url?: string | null; alerts?: readonly string[]; headings?: readonly string[]; buttons?: readonly string[]}
export interface SignInEvidence {
    source: string;
    /** The stage or step at which the page was seen, and why it is recorded: closed labels. */
    step: string; reason: string;
    /** The page state the provider code recognized. */
    state?: string;
    page?: SignInPageFacts;
    /** The HTTP status of the sign-in response or document, where already observed. */
    httpStatus?: number | null;
    /** Structural facts the provider code adds, such as which part of a form was missing. */
    details?: readonly string[];
}
export const EVIDENCE_BYTES = 16_384, EVIDENCE_RECORDS = 60;

/** Words of sign-in pages kept when capitalized. Any other capitalized word may be a name. */
const ordinary = new Set(`a about accept access account accounts activity after again agree all allow already also always an and another any app apple apply are as at
 attempt attempts available avoid back because been before below blocked book booking browser but by call can cancel cannot captcha card care case challenge change check
 choose clear click close code complete confirm contact continue cookies could create credentials current customer date denied details device did different disabled dismiss
 do does done down each edit either email enable enroll enter entered error errors expired failed field fields find finish first flight flights follow for forgot found from get
 go google had has have having hello help here hey hi hide home hotel hotels however human if in incorrect info information invalid is issue issues it join just keep last later learn
 leave let link loading locked log logged logging login logout longer make many match matches may maximum me member members membership menu message method miles minute minutes
 missing mobile more must my name need network new next no not note notice now number of off offline ok okay on once one online only open or other our out page partner
 passkey password passwords phone please points policy press previous privacy problem proceed profile protect provide provided re-enter ready reason recognize recognized
 records refresh register remember remembered request required resend reservation reservations reset retry return reward rewards robot save saved search secure security
 select send sent service session settings show sign signed signing signup site skip some something sorry start status stay step still submit success successful support
 switch system temporarily terms text thank thanks that the their then there these they this though time to too travel trip trips trouble try trying turn two
 unable unavailable unexpected unknown unlock unusual up update us use used user username valid verification verify via view visit wait warning was we website welcome went were
 what when where which while with without would wrong yes yet you your
 advantage airlines air alaska american bonvoy business chase club connections credit delta diamond elite expedia express friends gold group hilton honors ihg intercontinental
 marriott mastercard mileage mileageplus myunited pass platinum plus silver sky skymiles star studio titanium united visa world atmos
 january february march july september october november december monday tuesday wednesday thursday friday saturday sunday am pm`.split(/\s+/));
const known = (word: string): boolean => ordinary.has(word.toLowerCase().replace(/[’']/g, "'").replace(/n't$|'(?:s|re|ve|ll|d|m)$/, '')) || /^(?:don|won|can|isn|doesn|didn|couldn|aren|haven|hasn|wasn)['’]t$/i.test(word);
const afterError = (text: string, at: number): boolean => /\berror(?: code)?[\s:#(-]*$/i.test(text.slice(0, at));
const digits = (text: string): number => (text.match(/\d/g) ?? []).length;

/** One page text without personal values: emails, masked values, long tokens, numbers of four or
 * more digits, balances and card endings, and every capitalized or non-Latin word that is not an
 * ordinary word of a sign-in page. A short code after the word "error" stays. */
export function redactPageText(value: string): string {
    return value.replace(/\s+/g, ' ').trim()
        .replace(/\S*@\S*/g, '[email]')
        .replace(/\S*[*•●∗＊]\S*/gu, token => token.length === 1 ? token : '[masked]')
        .replace(/\S{32,}/g, '[token]')
        .replace(/\b(ending|ends)( in| with)? \S*\d\S*/gi, '$1$2 [number]')
        .replace(/[\p{L}\d]*\d[\p{L}\d]*(?:[ .,()/+-]{1,3}[\p{L}\d]*\d[\p{L}\d]*)*/gu, (number: string, at: number, text: string) =>
            afterError(text, at) && /^[A-Z]{0,8}\d{1,5}$/.test(number) ? number
                : digits(number) >= 4 || /[$€£¥]\s?$/.test(text.slice(0, at)) || /^\s*(?:award |bonus )?(?:miles|points|pts|nights|credits|usd|dollars)\b/i.test(text.slice(at + number.length)) ? '[number]' : number)
        .replace(/\b(welcome(?: back)?|hi|hello|hey|good (?:morning|afternoon|evening)|(?:signed|logged|sign|log) in as|continue as|not)([,:]? )((?:[\p{L}'’-]+ ?){1,4})/giu,
            (_all, greeting: string, gap: string, words: string) => greeting + gap + words.replace(/[\p{L}'’-]+/gu, word => known(word) ? word : '[word]'))
        // Placeholders are lower case, so only page words are looked at.
        .replace(/[\p{L}\p{M}][\p{L}\p{M}'’]*/gu, (word: string, at: number, text: string) =>
            /^\p{Ll}/u.test(word) || known(word) || afterError(text, at) && /^\d/.test(text.slice(at + word.length)) ? word : '[word]');
}

/** A page address as origin and path. Query names stay without their values; the fragment goes. */
export function redactPageUrl(value: string): string | undefined {
    let url: URL;
    try { url = new URL(value); } catch { return undefined; }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    const segments = url.pathname.split('/').map(part => !part || /^[A-Za-z][A-Za-z0-9._-]{0,39}$/.test(part) && digits(part) < 4 ? part : '[redacted]');
    const names = [...new Set(url.searchParams.keys())].filter(name => /^[A-Za-z][A-Za-z_.-]{0,29}$/.test(name)).slice(0, 12);
    return url.origin + segments.join('/') + (names.length ? '?' + names.map(name => name + '=').join('&') : '');
}

const label = (value: unknown): string => typeof value === 'string' && /^[a-z][a-z0-9._-]{0,95}$/i.test(value) && digits(value) < 4 ? value : 'unrecognized';
/** Distinct non-empty texts, redacted and cut to the given sizes. */
const texts = (values: readonly string[] | undefined, count: number, length: number): string[] =>
    [...new Set((values ?? []).map(value => redactPageText(String(value).slice(0, 4000))).filter(Boolean))].slice(0, count)
        .map(value => value.length > length ? value.slice(0, length) + '...' : value);

let written = 0, lastSeen = '';

/** Appends one record to this call's evidence file. A page seen again unchanged at the same step
 * for the same reason is not written twice. */
export function writeSignInEvidence(event: SignInEvidence): void {
    try {
        // As in request-trace.ts: a test run on its own never writes to the real folder.
        if (written >= EVIDENCE_RECORDS || process.env.NODE_TEST_CONTEXT && !process.env.PA_TRACE_HOME) return;
        const {page = {}, httpStatus} = event, url = page.url ? redactPageUrl(page.url) : undefined, source = label(event.source);
        const seen = {source, step: label(event.step), reason: label(event.reason), ...event.state !== undefined ? {state: label(event.state)} : {}, ...url ? {url} : {},
            ...typeof httpStatus === 'number' && httpStatus >= 100 && httpStatus <= 599 ? {httpStatus} : {},
            alerts: texts(page.alerts, 8, 600), headings: texts(page.headings, 8, 160), buttons: texts(page.buttons, 24, 80),
            ...event.details?.length ? {details: texts(event.details, 24, 200)} : {}};
        const key = JSON.stringify(seen);
        if (key === lastSeen) return;
        const id = callId(), steps = takeSignInSteps(source);
        const line = () => JSON.stringify({at: new Date().toISOString(), call: id, ...seen, steps}) + '\n';
        let text = line();
        while (Buffer.byteLength(text) > EVIDENCE_BYTES && steps.length) { steps.shift(); text = line(); }
        const directory = traceDirectory();
        fs.mkdirSync(directory, {recursive: true, mode: 0o700});
        fs.appendFileSync(path.join(directory, id + '.sign-in.jsonl'), text, {mode: 0o600});
        written++; lastSeen = key;
    } catch { /* Evidence never alters a sign-in. */ }
}
