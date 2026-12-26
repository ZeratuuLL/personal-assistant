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
 * What can still remain: names outside greetings ("Hi, x") and account labels ("Continue as x", "Name: x")
 * are not covered. There a name, or a code of letters only, stays when it is in lower case ("robin, try
 * again") or is itself one of the ordinary words below. That is the boundary of these rules. An
 * ordinary word after "code is" stays too ("your code is travel"): real codes are digits or mixed
 * tokens, and hiding words there would erase "your code is invalid". */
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
 attempt attempts available avoid back balance because been before below blocked book booking browser but by call can cancel cannot captcha card care case challenge change check
 choose clear click close code complete confirm contact continue cookies cookie could create credentials current customer date denied details device did different disabled dismiss
 do does done down each edit either email enable enroll enter entered error errors expired failed field fields find finish first flight flights follow for forgot found from get good morning afternoon evening
 go google had has have having hello help here hey hi hide home hotel hotels however human if in incorrect info information invalid is issue issues it join just keep last later learn
 leave let link loading locked log logged logging login logout longer make many match matches may maximum me member members membership menu message method miles minute minutes
 missing mobile more must my name need network new next no not note notice now number of off offline ok okay on once one online only open or other our out page partner
 passkey password passwords phone please points policy press previous privacy problem proceed profile protect provide provided re-enter ready reason recognize recognized
 records reference refresh register remember remembered request required resend reservation reservations reset retry return reward rewards robot save saved search secure security
 select send sent service session settings show sign signed signing signup site skip some something sorry start status stay step still submit success successful support
 switch system temporarily terms text thank thanks that the their then there these they this though time to too travel trip trips trouble try trying turn two
 unable unavailable unexpected unknown unlock unusual up update us use used user username valid verification verify via view visit wait warning was we website welcome went were
 what when where which while with without would wrong yes yet you your
 advantage airlines air alaska american bonvoy business chase club connections credit delta diamond elite expedia express friends gold group hilton honors ihg intercontinental
 agent assist assistance browse chat conversation decline during live screen screenshare share shared sharing solution tab tool view viewing window
 alphanumeric auth authorization basic bearer case character digest digit economy factor letter letters lowercase multi numbers non sensitive special timed two uppercase visible words hidden masked
 marriott mastercard mileage mileageplus myunited pass platinum plus silver sky skymiles star studio titanium united visa world atmos
 january february march july september october november december monday tuesday wednesday thursday friday saturday sunday am pm`.split(/\s+/));
const base = (word: string): string => word.toLowerCase().replace(/[’']/g, "'").replace(/n't$|'(?:s|re|ve|ll|d|m)$/, '');
const known = (word: string): boolean => ordinary.has(base(word)) || /^(?:don|won|can|isn|doesn|didn|couldn|aren|haven|hasn|wasn)['’]t$/i.test(word);
const afterError = (text: string, at: number): boolean => /\berror(?: code)?[\s:#(-]*$/i.test(text.slice(0, at));
const digits = (text: string): number => (text.match(/\d/g) ?? []).length;

/** Words that end a personal value: what follows a greeting or a label is hidden up to one of these. */
const plainWords = new Set(`a an and another are back by can could enter for forgot from has have if in is it let log must not on or our please reset sign that the there this to
 try was we were with you your`.split(/\s+/));
/** The words of a personal value, hidden whatever they are, up to a sentence's end, a comma or a plain word.
 * The first `always` words of a sentence are hidden even when they are plain ones ("an nguyen"), and so are an
 * initial ("A.") and the word after it. */
function hide(words: string, always = 0): string {
    let open = true, comma = false;
    return words.replace(/[^ ]+/g, token => {
        const initial = /^\p{L}\.$/u.test(token);
        open &&= always > 0 || !comma && (initial || !plainWords.has(base(token.replace(/[^\p{L}'’]/gu, ''))));
        if (!open) return token;
        always = initial ? Math.max(1, always - 1) : always - 1;
        // Hidden already: the value goes on after it.
        if (/^\[\w+\]$/.test(token)) return token;
        if (/[.!?;]$/.test(token) && !initial) open = false;
        comma ||= token.endsWith(',');
        return token.replace(/[\p{L}\p{M}][\p{L}\p{M}'’-]*/gu, '[word]');
    });
}
const words = String.raw`((?:[\p{L}\p{M}'’.-]+[,;!?]? ?){1,6})`;
/** A greeting, whatever stands between it and the name ("Hi, x", "Hi - x"), and up to six words, none of them
 * the start of another greeting, which is judged by itself. */
const greetings = String.raw`welcome(?: back)?|(?:hi|hello|hey)(?: there)?|good (?:morning|afternoon|evening)|(?:signed|logged|sign|log) in as|continue as`;
const between = String.raw`[^\p{L}\p{M}\d\[\]'’ ]`;
const greeting = new RegExp(String.raw`(?<![\p{L}\p{M}\d])(${greetings})((?: ?${between})* )((?:(?!(?:${greetings})(?![\p{L}\p{M}]))[\p{L}\p{M}\d'’.\[\]-]+[,;!?]? ?){1,6})`, 'giu');
/** Ordinary words that are also names. Any other one right after "Hello!" or "Welcome -" starts a sentence. */
const alsoNames = new Set('alaska case chase delta diamond gold guest hilton marriott may miles page platinum silver sky star titanium'.split(' '));
const startsSentence = (gap: string, text: string): boolean => {
    const first = /[\p{L}\p{M}'’]+/u.exec(text)?.[0] ?? '';
    return /[^,: ]/.test(gap) && !/^\p{L}\./u.test(text) && known(first) && !alsoNames.has(base(first));
};
/** Greetings with the spaces a page left out: after an address or a word ("united.comWelcome"), before what
 * follows ("Welcomerobin", "HiRobin"), and after a separator ("Hi,robin"). "hirobin" cannot be told from a word. */
const spacedGreetings = (text: string): string => text
    .replace(/(?<=\p{Ll})(?=(?:Welcome|Hello)(?!\p{Ll}))|(?<=\.(?:com|net|org|gov|edu))(?=(?:Welcome|Hello|Hi|Hey|Good|Signed|Logged|Sign|Log|Continue)(?!\p{Ll}))/gu, ' ')
    .replace(/(?<![\p{L}\p{M}\d])(welcome|hello)(?!(?:s|d|ing)(?!\p{L}))(?=\p{L})/giu, '$1 ')
    .replace(/(?<![\p{L}\p{M}\d])([Bb]ack|[Hh]i|[Hh]ey|[Tt]here|[Mm]orning|[Aa]fternoon|[Ee]vening|[Aa]s)(?=\p{Lu})/gu, '$1 ')
    .replace(new RegExp(String.raw`(?<![\p{L}\p{M}\d])((?:${greetings})(?: ?${between})+)(?=[\p{L}\d\[])`, 'giu'), '$1 ');
const personLabel = new RegExp(String.raw`\b((?:holder|name|owner|guest|travell?er|passenger|member|customer|user|(?:user|login|account) id|profile|username)(?: ?[:=#] ?)|holder )` + words, 'giu');
const secretLabel = /(?<!\b(?:error|status) )\b((?:cookies?|session|token|bearer|password|passcode|passphrase|pin|otp|code|name)(?: ?[:=] ?| is ))([^ ]+)/giu;
/** A small number that explains: "15 minutes", "3 attempts", "8 to 20 characters". */
const explains = /^(?: ?(?:to|or|and|-|–) ?\d{1,2})?[ -]?(?:more )?(?:minutes?|hours?|days?|seconds?|attempts?|tries|times?|characters?|digits?|letters?)\b/i;

/** Digits of every script as 0 to 9, so one set of rules covers them. */
const asciiDigits = (text: string): string => text.normalize('NFKC').replace(/\p{Nd}/gu, digit => {
    let zero = digit.codePointAt(0)!;
    if (zero < 128) return digit;
    // A script's ten digits are consecutive code points.
    while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero--;
    return String((digit.codePointAt(0)! - zero) % 10);
});
/** A header's value ("Authorization: Bearer x", "X-Auth-Token: x") up to the text's end, and a bearer token anywhere. */
const header = /\b((?:[\w-]*authorization|set-cookie|x-[a-z-]+) ?: ?)[^ ].*/gi, bearer = /\b(bearer )(?!token\b)[^ ]+/gi;
/** Words joined by a dot, an underscore or a hyphen: a username ("robin.smith"), unless every part is an
 * ordinary word ("one-time") or it is a site's address ("united.com"). */
const joined = /[\p{L}\p{M}\d]+(?:[._-][\p{L}\p{M}\d]+)+/gu, siteDomain = /^(?:[a-z][a-z\d-]*\.)+(?:com|net|org|gov|edu)$/i;
const username = (token: string): boolean => /\p{L}/u.test(token) && !siteDomain.test(token) && !token.split(/[._-]/).every(part => /^(?:\d+|[a-z])$/i.test(part) || known(part));

/** Words run together ("agentWelcome", "ScreenShare") with their spaces back, so that the rules for greetings,
 * labels and names see each one; a piece that is no ordinary word gets a capital, so it is hidden like a name.
 * With no ordinary word among them, or with a piece too short to be one, it may be a code and stays whole. */
function apart(word: string): string {
    const pieces = word.split(/(?<=\p{Ll})(?=\p{Lu})/u);
    if (known(word) || pieces.length > 4 || !pieces.some(piece => piece.length > 2 && known(piece)) || pieces.some(piece => piece.length < 3 && !known(piece))) return word;
    return pieces.map(piece => known(piece) ? piece : piece[0]!.toUpperCase() + piece.slice(1)).join(' ');
}

/** One page text without personal values: emails, masked values, name=value pairs, long or mixed-case
 * tokens, every number but one that explains a limit or follows the word "error", what follows a
 * greeting or a label such as "account holder:" or "code is", and every capitalized or non-Latin word
 * that is not an ordinary word of a sign-in page. */
export function redactPageText(value: string): string {
    return asciiDigits(value).replace(/\s+/g, ' ').trim()
        .replace(/\S*@\S*/g, '[email]')
        .replace(header, '$1[value]').replace(bearer, '$1[value]')
        .replace(/\S*[*•●∗＊]\S*/gu, token => token.length === 1 ? token : '[masked]')
        .replace(/[^\s=]+=\S+/g, '[value]')
        .replace(/\S{32,}/g, '[token]')
        .replace(/^.*$/, spacedGreetings)
        .replace(joined, (token: string, at: number, text: string) => username(token) && !afterError(text, at) ? '[word]' : token)
        .replace(/[\p{L}\p{M}]*\p{Ll}\p{Lu}[\p{L}\p{M}]*/gu, apart)
        .replace(greeting, (_all, words: string, gap: string, person: string) => words + gap + (/ as$/i.test(words) ? hide(person, 2) : startsSentence(gap, person) ? person : hide(person)))
        .replace(/((?:^|[.!?] )not )([^.!?]{1,80})(?=\?)/gi, (_all, not: string, person: string) => not + hide(person))
        .replace(personLabel, (_all, label: string, person: string) => label + hide(person, /[:=#] ?$/.test(label) ? 2 : 0))
        .replace(secretLabel, (_all, label: string, secret: string) => {
            const bare = secret.replace(/^[^\p{L}\p{M}\d[]+|[^\p{L}\p{M}\d\]]+$/gu, '');
            return label + (!bare || bare.startsWith('[') || (/ is $/i.test(label) ? known(bare) : plainWords.has(base(bare))) ? secret : secret.replace(bare, () => '[value]'));
        })
        .replace(/[\p{L}\d]*\d[\p{L}\d]*(?:[ .,()/+-]{1,3}[\p{L}\d]*\d[\p{L}\d]*)*/gu, (number: string, at: number, text: string) =>
            afterError(text, at) && /^[A-Z]{0,8}\d{1,5}$/.test(number) || /^\d{1,3}(?:[ -]\d{1,2})?$/.test(number) && explains.test(text.slice(at + number.length)) ? number : '[number]')
        // Placeholders are lower case, so only page words are looked at.
        .replace(/[\p{L}\p{M}][\p{L}\p{M}'’]*/gu, (word: string, at: number, text: string) =>
            known(word) || afterError(text, at) && /^\d/.test(text.slice(at + word.length)) ? word
                : /\p{Ll}\p{Lu}/u.test(word) || word.length >= 20 ? '[token]' : /^\p{Ll}/u.test(word) ? word : '[word]');
}

/** Words of a sign-in address, beside the ordinary ones. Any other part of a path or query name may be
 * a name or a token. */
const addressWords = new Set(`api as aspx auth auth2 authenticate authentication authn authorization authorize brd callback cb challenge client consent csrf dash data default do en
 expired flightsearch flow fsr gb graphql guest htm html id identity idp index init jsp lang locale locales loyalty main mfa mi myaccount myunited nonce oauth oauth2 oidc otp
 portal redirect response resume results room rooms saml scope signin source sso state success travel type u ui uk uri url us v1 v2 v3 web www`.split(/\s+/));
const addressPart = (part: string): boolean => part.length <= 40 &&
    part.replace(/([a-z])([A-Z])/g, '$1 $2').split(/[^\p{L}\p{M}\d%]+/u).every(piece => /^[A-Za-z]{0,2}$/.test(piece) || addressWords.has(piece.toLowerCase()) || known(piece));

/** A page address as origin and path. Query names stay without their values; the fragment goes, and
 * so does every part that is not a word of sign-in addresses. */
export function redactPageUrl(value: string): string | undefined {
    let url: URL;
    try { url = new URL(value); } catch { return undefined; }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    const path = url.pathname.split('/'), segments = path.slice(0, 12).map(part => addressPart(part) ? part : '[redacted]');
    const names = [...new Set(url.searchParams.keys())].filter(name => name && addressPart(name)).slice(0, 12);
    return url.origin + segments.join('/') + (path.length > 12 ? '/...' : '') + (names.length ? '?' + names.map(name => name + '=').join('&') : '');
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
            details: event.details?.length ? texts(event.details, 24, 200) : undefined};
        const key = JSON.stringify(seen);
        if (key === lastSeen) return;
        const id = callId(), steps = takeSignInSteps(source);
        // Over the size: the least telling entries go first, the first alert last.
        const {buttons, details = [], headings, alerts} = seen, line = () => JSON.stringify({at: new Date().toISOString(), call: id, ...seen, steps}) + '\n';
        let text = line();
        while (Buffer.byteLength(text) > EVIDENCE_BYTES) {
            if (steps.length > 20) steps.shift();
            else if (![buttons, details, headings, steps, alerts].find(list => list.length)?.pop()) return;
            text = line();
        }
        const directory = traceDirectory();
        fs.mkdirSync(directory, {recursive: true, mode: 0o700});
        fs.appendFileSync(path.join(directory, id + '.sign-in.jsonl'), text, {mode: 0o600});
        written++; lastSeen = key;
    } catch { /* Evidence never alters a sign-in. */ }
}
