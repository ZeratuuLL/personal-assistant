import type {CaptureContext, CaptureHooks} from '../capture-core.js';
import type {Results, ErrorCode} from '../../contract.js';

/** Hilton capture mechanics (C1b-4), composed with capture-core.ts by the
 * generated dispatcher for https://www.hilton.com documents only. Serialized
 * alone: type-only imports, every helper inside this function. */
export function hiltonCapture(ctx: CaptureContext): CaptureHooks {
    const {request, out, own, path, fact, truth, copy, wait, pageFacts, privateRequestValues} = ctx;
    const hiltonProfiles = (env: unknown) => {
        const validObject = !!env && typeof env === 'object' && Object.getPrototypeOf(env) === Object.prototype;
        const endpoint = (v: unknown) => { try { return typeof v === 'string' && v.length <= 512 && new URL(v, location.origin).href === 'https://www.hilton.com/graphql/customer'; } catch { return false; } };
        const id = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= 512;
        const app = own(env, 'APP_NAME'), ohw = own(env, 'DX_AUTH_APP_ID_OHW'), customer = own(env, 'DX_AUTH_API_CUSTOMER_APP_ID');
        const base = validObject && endpoint(own(env, 'DX_GRAPHQL_CLIENT_URI'));
        const search = base && app === 'dx_shop_search_app' && id(customer) && endpoint(own(env, 'BROWSER_DX_GQL_URI'));
        return {auth: base && !!ohw && (app === undefined || app === '' || app === 'dx_auth2_app'),
            guests: base && app === 'dx_guests_app' && (id(ohw) || id(customer)), search,
            catalog: base && app === 'dx_shop_search_app' && endpoint(own(env, 'BROWSER_DX_GQL_URI')),
            pricing: base && (own(env, 'APP_VER') === undefined || typeof own(env, 'APP_VER') === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:+-]{0,95}$/.test(own(env, 'APP_VER')))};
    };
    const metadata = () => {
        const raw = document.cookie;
        if (raw.length > 65536) throw new Error('oversized');
        const values = raw.split(';').map(v => v.trim()).filter(v => v.startsWith('webGuestMetadata='));
        if (values.length !== 1) return undefined;
        if (values[0]!.length > 8192) throw new Error('oversized');
        const parsed = JSON.parse(decodeURIComponent(values[0]!.slice(17)));
        return {guestId: own(parsed, 'guestId'), webGuestTokenType: own(parsed, 'webGuestTokenType'), userRealm: own(parsed, 'userRealm')};
    };
    return {
        // B3-U: the registered `hilton.rooms-continuity` rule, only for the configuration and
        // native-metadata SDK reads and the availability/rooms/payment fetches of a rooms document.
        // Primitive equality only: no page-replaceable method decides eligibility.
        readContinuity: () => (request.fetch ? request.source === 'hilton.availability' || request.source === 'hilton.rooms' || request.source === 'hilton.payment' : request.source === 'hilton.configuration' || request.source === 'hilton.native-metadata')
            ? {origin: 'https://www.hilton.com', path: '/en/book/reservation/rooms/', query: ['ctyhocn', 'arrivalDate', 'departureDate', 'room1NumAdults', 'displayCurrency'], registeredOnly: true, presentation: [], ignorePresentation: false, addedAfter: [], numberedFragment: false} : undefined,
        rootCheck: undefined,
        // The pre-split shared selector, kept byte-for-byte: each class selector costs page reads.
        renderedSelector: 'a.login-signin,a.login-signout,button,a,[role="button"]',
        headerFacts: (el, _header, _label, _normalizedLabel, renderedText, seen) => {
            if (request.source === 'hilton.session') {
                seen.signin ||= el.matches('button,a,[role="button"]') && /^sign in$/i.test(renderedText ?? '');
            }
        },
        negativeForm: (formNodes, rendered) => location.pathname === '/en/hilton-honors/login/' && formNodes.some(password => {
            if (!password.matches('input[type="password"]')) return false;
            const form=password.closest('form');
            return !!form && formNodes.some(el=>form.contains(el)&&el.matches('input[type="text"],input[type="email"]')) && formNodes.some(el=>form.contains(el)&&(el.matches('input[type="submit"]')||el.tagName==='BUTTON'&&/^sign in$/i.test(rendered(el)??'')));
        }),
        sdk: source => {
            if (source === 'hilton.session') {
                // Ruling 2 / reviewed account-page: only these two ordinary
                // lookups may invoke accessors. Do not reflect the method: a
                // legacy Proxy permits reflection only for guestInfoPromise.
                const negative = () => { const seen = pageFacts('negative'); fact('page.password-visible',truth(seen.password)); fact('page.signin-visible',truth(seen.signin)); return seen; };
                const shape = (v: unknown) => v === undefined ? 'absent' : v === null ? 'null' : typeof v === 'function' ? 'callable' : typeof v === 'object' ? 'object' : 'other';
                let phase = 'none';
                const providerRead = <T>(at: string, read: () => T): {ok:true;value:T} | {ok:false} => {
                    try { return {ok:true,value:read()}; } catch { phase=at;return {ok:false}; }
                };
                const descriptor = (client: unknown, when: 'before'|'after', original?: unknown) => {
                    const read=providerRead('descriptor-'+when,()=>Object.getOwnPropertyDescriptor(client,'guestInfoPromise'));
                    if (!read.ok) return read;
                    const d=read.value, data=!!d&&Object.hasOwn(d,'value');
                    fact('sdk.promise-'+when+'-descriptor',!d?'absent':data?'data':'accessor');
                    if (when==='before') fact('sdk.promise-own-data',truth(data));
                    if (!data) return {ok:false as const};
                    const value=d!.value;
                    // After awaiting, legacy compares the own-data value only. Never
                    // inspect a replacement promise/Proxy or invoke its traps.
                    const nativeRead=when==='after'?{ok:true as const,value:value===original}:providerRead('descriptor-'+when,()=>value instanceof Promise&&Object.getPrototypeOf(value)===Promise.prototype);
                    if (!nativeRead.ok) return nativeRead;
                    // A changed object was deliberately not inspected. Omit its
                    // kind rather than claiming it is non-native.
                    if(when==='before'||value===original||value==null||!['object','function'].includes(typeof value))fact('sdk.promise-'+when+'-kind',value===undefined?'absent':value===null?'null':nativeRead.value?'native-promise':'other');
                    if (when==='before') fact('sdk.promise-native',truth(nativeRead.value));
                    return {ok:true as const,value,native:nativeRead.value};
                };
                const inspect = async () => {
                    const refusal=pageFacts('refusal');fact('page.refusal',truth(refusal.refusal));
                    if(refusal.refusal)return;
                    const first=providerRead('receiver-before',()=>(window as unknown as {authClient?: any}).authClient);
                    if(!first.ok)return;
                    const client=first.value;
                    fact('sdk.receiver-before-kind',shape(client));fact('sdk.present',truth(client!==undefined&&client!==null));
                    const read=providerRead('method-before',()=>client?.getIsLoggedIn);
                    if(!read.ok)return;
                    const method=read.value;
                    fact('sdk.method-before-kind',method==null?shape(method):typeof method==='function'?'callable':'other');fact('sdk.callable',truth(typeof method==='function'));
                    if(method!=null&&typeof method!=='function')return;
                    const called=providerRead('call-before',()=>method==null?undefined:Reflect.apply(method,client,[]));
                    if(!called.ok)return;
                    fact('sdk.login-before',truth(called.value));
                    if(called.value!==true){
                        negative();
                        if(client==null){
                            const title=document.title;
                            fact('reference-page.present',truth(title==='Hilton Page Reference Code'));
                            fact('login-title.present',truth(title==='Hilton Honors Login'));
                            if(title!=='Hilton Page Reference Code')fact('app-shell.present',truth(pageFacts('app').app));
                        }
                        return;
                    }
                    const current=descriptor(client,'before');
                    if(!current.ok||!current.native)return;
                    let raw:unknown;
                    try { raw=await wait(new Promise<unknown>((resolve,reject)=>Promise.prototype.then.call(current.value,resolve,reject)));fact('sdk.await','fulfilled'); }
                    catch { if(Date.now()>=request.deadline)throw new Error('timeout');phase='await';fact('sdk.await','rejected');return; }
                    if(window!==window.top||document!==ctx.originalDocument||location.origin!==request.origin)return;
                    const next=providerRead('receiver-after',()=>(window as unknown as {authClient?: any}).authClient);
                    if(!next.ok)return;
                    fact('sdk.receiver-same',truth(next.value===client));if(next.value!==client)return;
                    const afterMethod=providerRead('method-after',()=>client.getIsLoggedIn);
                    if(!afterMethod.ok)return;
                    fact('sdk.method-after-kind',afterMethod.value==null?shape(afterMethod.value):typeof afterMethod.value==='function'?'callable':'other');
                    fact('sdk.method-same',truth(afterMethod.value===method));
                    if(typeof afterMethod.value!=='function')return;
                    const afterCall=providerRead('call-after',()=>Reflect.apply(afterMethod.value,client,[]));
                    if(!afterCall.ok)return;
                    fact('sdk.login-after',truth(afterCall.value));
                    if(afterCall.value!==true){if(afterCall.value===false)negative();return;}
                    const final=descriptor(client,'after',current.value);
                    if(!final.ok)return;
                    fact('sdk.promise-same',truth(final.value===current.value));if(final.value!==current.value)return;
                    // Identity is observed only after the second original call.
                    // hotel-page.test.ts missing/null identity fixtures (27d525f).
                    // This finite distinction does not change the identity proof.
                    const member=path(raw,['guest','hhonors','hhonorsNumber']);
                    fact('sdk.member-nullish',truth(member==null));
                    out.value=copy({guest:{hhonors:{hhonorsNumber:member}}});
                };
                return {run: inspect, after: () => { fact('sdk.error-phase',phase); }};
            }
            if (source === 'hilton.native-metadata') {
                // account-page.ts native preflight at 27d525f. Inspect only the
                // three registered cookie names; values never enter the capture.
                const observe = () => {
                    const reference=document.title==='Hilton Page Reference Code';fact('reference-page.present',truth(reference));
                    if(reference)return;
                    const page=pageFacts('refusal');fact('page.refusal',truth(page.refusal));fact('page.challenge',truth(page.challenge));
                    if(page.refusal||page.challenge)return;
                    let raw:unknown;try{raw=document.cookie}catch{fact('metadata.envelope','error');return;}
                    if(typeof raw!=='string'){fact('metadata.envelope','invalid');return;}
                    if(raw.length>65536){fact('metadata.envelope','over-limit');return;}
                    const matches:string[]=[];let authentication=false,wso2=false;
                    for(const part of raw.split(';')){
                        const at=part.indexOf('=');if(at<0)continue;const name=part.slice(0,at).trim();
                        if(name==='webGuestMetadata')matches.push(part.slice(at+1).trim());
                        if(name==='authentication')authentication=true;if(name==='wso2AuthToken')wso2=true;
                    }
                    fact('metadata.authentication-present',truth(authentication));fact('metadata.wso2-present',truth(wso2));
                    if(!matches.length){fact('metadata.envelope','absent');return;}
                    if(matches.length!==1){fact('metadata.envelope','invalid');return;}
                    if(matches[0]!.length>8192){fact('metadata.envelope','over-limit');return;}
                    let data:unknown;try{data=JSON.parse(decodeURIComponent(matches[0]!))}catch{fact('metadata.envelope','invalid');return;}
                    if(!data||typeof data!=='object'||Array.isArray(data)){fact('metadata.envelope','invalid');return;}
                    fact('metadata.envelope','valid');
                    const token=own(data,'webGuestTokenType'),id=own(data,'guestId'),realm=own(data,'userRealm');
                    const valid=typeof id==='string'&&/^[1-9][0-9]{0,31}$/.test(id)||typeof id==='number'&&Number.isSafeInteger(id)&&id>0;
                    fact('metadata.token-kind',['user','app','tempLogin'].includes(token)?token:'other');fact('metadata.corporate',truth(realm==='corp'));fact('metadata.guest-valid',truth(valid));
                    if(token!=='user'||realm==='corp'||!valid)fact('metadata.negative-form',truth(pageFacts('form').negativeForm));
                };
                return {run: () => { observe(); return undefined; }, after: undefined};
            }
            if (source === 'hilton.configuration') return {run: () => {
                const env = own(window, '__ENV'), profiles = hiltonProfiles(env), name = own(env, 'APP_NAME');
                // Compatibility classes of the same two own-data fields the pricing
                // profile already checks. Closed values only; the endpoint path is
                // the one string kept, and only when it is a same-origin plain path in
                // a bounded ASCII grammar. Never authority to fetch or to sign in.
                const kind = (v: unknown) => v === undefined ? 'absent' : v === null ? 'null' : Array.isArray(v) ? 'array' : ['string', 'number', 'boolean', 'object'].includes(typeof v) ? typeof v : 'other';
                const uri = own(env, 'DX_GRAPHQL_CLIENT_URI'), version = own(env, 'APP_VER');
                let endpointPath: string | undefined;
                fact('config.endpoint-type', kind(uri));
                if (typeof uri === 'string') {
                    let u: URL | undefined;
                    try { if (uri.length <= 512) u = new URL(uri, location.origin); } catch { u = undefined; }
                    fact('config.endpoint', uri.length > 512 ? 'over-limit' : !u ? 'invalid' : u.href === 'https://www.hilton.com/graphql/customer' ? 'valid' : 'different');
                    if (u) {
                        const sameOrigin = u.origin === 'https://www.hilton.com', userinfo = !!(u.username || u.password);
                        const query = u.href.split('#')[0]!.includes('?'), fragment = u.href.includes('#'), samePath = u.pathname === '/graphql/customer';
                        fact('config.endpoint-origin', sameOrigin ? 'same-origin' : 'foreign'); fact('config.endpoint-userinfo', truth(userinfo));
                        fact('config.endpoint-query', truth(query)); fact('config.endpoint-fragment', truth(fragment)); fact('config.endpoint-path', samePath ? 'equal' : 'different');
                        if (sameOrigin && !userinfo && !query && !fragment && !samePath && /^\/[a-z0-9_/-]{1,64}$/.test(u.pathname) && !/[a-z0-9_-]{40,}/i.test(u.pathname) && !/token|secret|password|passcode|credential/i.test(u.pathname)) endpointPath = u.pathname;
                    }
                }
                fact('config.version-type', kind(version));
                if (typeof version === 'string') fact('config.version', version.length > 96 ? 'over-limit' : /^[A-Za-z0-9][A-Za-z0-9._:+-]{0,95}$/.test(version) ? 'valid' : 'invalid');
                out.value = copy({APP_NAME: ['dx_auth2_app', 'dx_guests_app', 'dx_shop_search_app', 'dx-res-ui'].includes(name) ? name : undefined, APP_VER: version, endpointPath});
                fact('config.present', truth(env !== undefined)); fact('config.own-data', truth(!!env && typeof env === 'object' && Object.getPrototypeOf(env) === Object.prototype));
                fact('native-config.kind', profiles.auth ? 'auth' : profiles.guests ? 'guests' : profiles.search ? 'search' : 'unsupported');
                for (const [profile, valid] of Object.entries(profiles)) fact('config.profile-' + profile, truth(valid));
                return undefined;
            }, after: undefined};
            return undefined;
        },
        prepareFetch: (rule, url, _headers, input, operationName) => {
            if (rule.provider !== 'hilton') return undefined;
            const env = own(window, '__ENV'), profiles = hiltonProfiles(env), pricing = ['hilton.availability', 'hilton.rooms', 'hilton.payment'].includes(request.source);
            const application = profiles.auth ? 'dx_auth2_app' : profiles.guests ? 'dx_guests_app' : profiles.search ? 'dx_shop_search_app' : null;
            if (pricing ? !profiles.pricing : request.source === 'hilton.catalog' ? !profiles.catalog : !application) return 'unauthorized-endpoint';
            const keys = pricing ? ['DX_GRAPHQL_CLIENT_URI', 'APP_VER'] : request.source === 'hilton.catalog' ? ['APP_NAME', 'APP_VER', 'DX_GRAPHQL_CLIENT_URI', 'BROWSER_DX_GQL_URI'] : ['APP_NAME', 'DX_GRAPHQL_CLIENT_URI', 'DX_AUTH_APP_ID_OHW', 'DX_AUTH_API_CUSTOMER_APP_ID', ...(application === 'dx_shop_search_app' ? ['BROWSER_DX_GQL_URI'] : [])];
            const configStamp = keys.map(key => own(env, key));
            out.verifyPrivateSources = () => own(window, '__ENV') === env && keys.every((key, i) => own(env, key) === configStamp[i]);
            const app = pricing ? 'dx-res-ui' : request.source === 'hilton.catalog' ? 'dx_shop_search_app' : application!;
            url.searchParams.delete('operationName'); // Native order is part of the reviewed request trace.
            url.searchParams.set('appName', app);
            if (request.source !== 'hilton.guest') {
                const version = own(env, 'APP_VER') ?? (pricing ? 'dx-res-ui:0.0.1' : 'dx_shop_search_app:0.0.1');
                if (typeof version !== 'string' || version.length > 128 || /[\x00-\x1f\x7f]/.test(version)) return 'unauthorized-endpoint';
                url.searchParams.set('appVersion', version);
            }
            url.searchParams.set('operationName', operationName!);
            if (request.source !== 'hilton.guest') {
                url.searchParams.set('originalOpName', request.fetch!.originalOperationName ?? operationName!); url.searchParams.set('bl', 'en');
            }
            if (pricing) url.searchParams.set('ctyhocn', input.ctyhocn);
            out.before = {webGuestMetadata: metadata()};
            const meta = own(out.before, 'webGuestMetadata');
            if (own(meta, 'webGuestTokenType') !== 'user' || own(meta, 'userRealm') === 'corp' || !/^[1-9][0-9]{0,31}$/.test(String(own(meta, 'guestId')))) return 'unauthorized-endpoint';
            if (request.source !== 'hilton.catalog') input.guestId = own(meta, 'guestId');
            if (['hilton.availability', 'hilton.rooms', 'hilton.payment'].includes(request.source)) {
                out.pricingCache=request.fetch!.pricingCache;
                if(!out.pricingCache){
                    const cache=sessionStorage.getItem('ohwCacheId');
                    if(cache!==null&&(typeof cache!=='string'||!/^[A-Za-z0-9-]{1,128}$/.test(cache)))return 'unauthorized-endpoint';
                    out.pricingCache={value:cache??crypto.randomUUID(),origin:cache===null?'ephemeral':'existing'};
                }
                if(!/^[A-Za-z0-9-]{1,128}$/.test(out.pricingCache.value)||!['existing','ephemeral'].includes(out.pricingCache.origin))return 'unauthorized-endpoint';
                input.cacheId=out.pricingCache.value;privateRequestValues.push(out.pricingCache.value);
                fact('cache.origin',out.pricingCache.origin);
            }
            return undefined;
        },
        statusOnlyCompleteness: (rule, completeness) => rule.provider==='hilton'&&completeness==='0',
        afterFetch: rule => {
            if (rule.provider !== 'hilton') return;
            out.after = {webGuestMetadata: metadata()};
            const b = own(out.before, 'webGuestMetadata'), a = own(out.after, 'webGuestMetadata');
            // Native account fixtures accept number/string representations
            // of the same decimal guest ID, but require the exact token and
            // realm to survive the request. No raw identity leaves this fact.
            const guest=(v:unknown)=>typeof v==='string'&&/^[1-9][0-9]{0,31}$/.test(v)?v:typeof v==='number'&&Number.isSafeInteger(v)&&v>0?String(v):null;
            const beforeGuest=guest(own(b,'guestId')),afterGuest=guest(own(a,'guestId'));
            fact('metadata.before-after-equal',beforeGuest!==null&&beforeGuest===afterGuest&&own(b,'webGuestTokenType')===own(a,'webGuestTokenType')&&own(b,'userRealm')===own(a,'userRealm')?'equal':'different');
            fact('metadata.user-token', truth(own(b, 'webGuestTokenType') === 'user' && own(a, 'webGuestTokenType') === 'user'));
            fact('metadata.non-corporate', truth(own(b, 'userRealm') !== 'corp' && own(a, 'userRealm') !== 'corp'));
            // GraphQL aliases are resolved by the worker's validated document.
        },
        responseFacts: undefined,
    };
}

// The Hilton login observer is serialized as its own injected function.
export interface NetworkRequest {action: 'start' | 'read' | 'stop'; key: string; href: string; expiresAt: number}
export type NetworkReply = {ok: true; result: Results<'network.read'>} | {ok: false; code: ErrorCode};
/** Fixed login observation. Request bodies/headers are never inspected. Bounded
 * response bodies yield only registered value-free facts and are then discarded. */
export function hotelNetworkObservation(request: NetworkRequest): NetworkReply {
    type State = {href: string; expiresAt: number; count: number; status?: number; outcome: string; limit: 'rows' | 'bytes' | 'nodes' | null; akamai: boolean; form: {reset: string; invalid: string}; stop: () => void};
    const scope = globalThis as typeof globalThis & {__hotelConnectorNetworkV1?: Map<string, State>};
    const states = scope.__hotelConnectorNetworkV1 ??= new Map<string, State>();
    if (window !== window.top || location.origin !== 'https://www.hilton.com' || location.href !== request.href) return {ok: false, code: 'document-changed'};
    const own = (v: unknown, key: string): any => { if (!v || typeof v !== 'object') return undefined; const d = Object.getOwnPropertyDescriptor(v, key); return d && Object.hasOwn(d, 'value') ? d.value : undefined; };
    const approved = (url: unknown, method: unknown) => {
        if (typeof url !== 'string' || url.length > 8192 || method !== 'POST') return false;
        try { const u = new URL(url, location.href); return u.origin === location.origin && /^\/en\/auth2\/api\/guest\/login\/[^/]+\/$/.test(u.pathname) && !u.username && !u.password && !u.search && !u.hash; } catch { return false; }
    };
    const formFacts = (state: State) => {
        const walker = document.createTreeWalker(document, 0xffffffff), inputs: HTMLInputElement[] = [];
        let node: Node | null, count = 0;
        while ((node = walker.nextNode())) { if (++count > 12000) { state.limit = 'nodes'; return; } if (node.nodeType === 1 && (node as Element).tagName === 'INPUT') inputs.push(node as HTMLInputElement); }
        // Native recovery-page requires one password in the entire document,
        // including unnamed/other-named controls, before reading either value.
        const passwords = inputs.filter(n => n.type === 'password');
        const users = inputs.filter(n => ['text', 'email'].includes(n.type) && (n.name === 'username' || n.autocomplete === 'username' || n.type === 'email' && n.name === 'email'));
        if (passwords.length !== 1 || passwords[0]!.name !== 'password' || users.length !== 1 || !users[0]!.form || users[0]!.form !== passwords[0]!.form) { state.form = {reset: 'absent', invalid: 'absent'}; return; }
        const getter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.get!;
        state.form = {reset: getter.call(users[0]) === '' || getter.call(passwords[0]) === '' ? 'true' : 'false', invalid: users[0]!.getAttribute('aria-invalid') === 'true' || passwords[0]!.getAttribute('aria-invalid') === 'true' ? 'true' : 'false'};
    };
    let state = states.get(request.key);
    if (request.action === 'start') {
        if (state || states.size >= 64 || request.expiresAt <= Date.now() || request.expiresAt > Date.now() + 30000) return {ok: false, code: 'invalid-input'};
        if (states.size) return {ok: false, code: 'unauthorized-action'};
        const originalFetch = window.fetch, originalOpen = XMLHttpRequest.prototype.open, originalSend = XMLHttpRequest.prototype.send;
        const requests = new WeakMap<XMLHttpRequest, boolean>(), listeners = new Map<XMLHttpRequest, () => void>(), readers = new Set<ReadableStreamDefaultReader<Uint8Array>>();
        const pendingParses = new Set<() => void>();
        const current: State = {href: location.href, expiresAt: request.expiresAt, count: 0, outcome: 'no-request-observed', limit: null, akamai: false, form: {reset: 'absent', invalid: 'absent'}, stop: () => {}};
        let stopped = false;
        const active = () => !stopped && Date.now() < current.expiresAt && location.href === current.href;
        const count = () => { if (current.count >= 64) current.limit = 'rows'; else current.count++; current.outcome = 'response-unfinished'; };
        const classify = (status: number, value: unknown) => {
            if (!active()) return;
            current.status = status;
            const error = own(own(value, 'error'), 'status'), member = own(own(own(value, 'data'), 'userInfo'), 'hhonorsNumber');
            const validMember = typeof member === 'string' && /^[0-9]{4,32}$/.test(member) || typeof member === 'number' && Number.isSafeInteger(member) && member > 0 && /^[0-9]{4,32}$/.test(String(member));
            // 27d525f recovery-page:342; hotel-recovery-page:265. Only the
            // existing HTTP-equivalent codes, never raw errors or messages.
            const errors=own(value,'errors');
            const denied=Array.isArray(errors)&&errors.some(e=>[403,429,'403','429'].includes(own(own(e,'extensions'),'code')));
            current.outcome = [403, 429].includes(status) || denied ? 'denied' : [200, 400, 401].includes(status) && typeof error === 'string' && /^(invalid_credentials|invalid_password|incorrect_password|invalid_login|invalid_grant)$/.test(error) ? 'credential-rejected' : status === 200 && ['CHALLENGE', 'SOL'].includes(own(value, 'status')) ? 'challenge' : status === 200 && own(value, 'status') === 'CONTINUE' && validMember ? 'accepted' : 'request-observed';
        };
        const responseFacts = async (response: Response, url: string) => {
            if (!active() || response.redirected || response.type === 'opaqueredirect' || !approved(response.url || url, 'POST')) return;
            current.status = response.status;
            if (!response.body || !/^application\/(?:[a-z0-9.+-]+\+)?json\b/i.test(response.headers.get('content-type') ?? '')) { classify(response.status, undefined); return; }
            const declared = response.headers.get('content-length');
            if (declared && (!/^[0-9]+$/.test(declared) || Number(declared) > 65536)) { current.limit = 'bytes'; return; }
            let reader: ReadableStreamDefaultReader<Uint8Array> | undefined, finished=false;
            let cancel!:()=>void;
            const interrupted=new Promise<void>(resolve=>{cancel=resolve;});
            pendingParses.add(cancel);
            const timer=setTimeout(cancel,Math.max(0,Math.min(3000,current.expiresAt-Date.now())));
            try {
                reader = response.clone().body!.getReader(); readers.add(reader);
                await Promise.race([interrupted,(async()=>{
                    const decoder = new TextDecoder('utf-8', {fatal: true}); let bytes = 0, text = '';
                    while (active()&&!finished) {
                        const part = await reader!.read(); if (!active()||finished) return;
                        if (part.done) { classify(response.status, JSON.parse(text + decoder.decode())); return; }
                        bytes += part.value.byteLength;
                        if (bytes > 65536) { current.limit = 'bytes'; return; }
                        text += decoder.decode(part.value, {stream: true});
                    }
                })()]);
            } catch { if (active()) classify(response.status, undefined); }
            finally { finished=true;clearTimeout(timer);pendingParses.delete(cancel);if (reader) { readers.delete(reader); void reader.cancel().catch(() => {}); } }
        };
        const wrappedFetch: typeof fetch = function(this: Window, input, init) {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input instanceof Request ? input.url : undefined;
            const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
            let observe = active() && approved(url, method);
            if (observe && current.count >= 64) { current.limit = 'rows'; observe = false; }
            if (observe) count();
            const result = Reflect.apply(originalFetch, this, [input, init]) as Promise<Response>;
            // The site's continuation may replace the Document immediately.
            // Complete only the bounded fixed classification first, returning
            // the same Response and preserving the original rejection reason.
            return observe?result.then(async response=>{try{await responseFacts(response,url!);}catch{/* no response data escapes */}return response;}):result;
        };
        const wrappedOpen = function(this: XMLHttpRequest, method: string, url: string | URL, ...rest: any[]) {
            requests.set(this, active() && approved(typeof url === 'string' ? url : url.href, method));
            return Reflect.apply(originalOpen, this, [method, url, ...rest]);
        } as typeof XMLHttpRequest.prototype.open;
        const wrappedSend: typeof XMLHttpRequest.prototype.send = function(this: XMLHttpRequest, body) {
            if (active() && requests.get(this) && current.count >= 64) current.limit = 'rows';
            else if (active() && requests.get(this)) {
                count();
                const listener = () => {
                    listeners.delete(this);
                    if (!active() || !approved(this.responseURL, 'POST')) return;
                    try {
                        if (!['', 'text'].includes(this.responseType)) { classify(this.status, undefined); return; }
                        const text = this.responseText;
                        if (text.length > 65536 || new TextEncoder().encode(text).length > 65536) { current.limit = 'bytes'; return; }
                        classify(this.status, JSON.parse(text));
                    } catch { classify(this.status, undefined); }
                };
                listeners.set(this, listener); this.addEventListener('loadend', listener, {once: true});
            }
            return Reflect.apply(originalSend, this, [body]);
        };
        const onAkamai = () => { if (active()) current.akamai = true; };
        document.addEventListener('akamai-challenge-noreload', onAkamai);
        let timer: ReturnType<typeof setTimeout>;
        current.stop = () => {
            if (stopped) return;
            formFacts(current); stopped = true; clearTimeout(timer);
            document.removeEventListener('akamai-challenge-noreload', onAkamai);
            if (window.fetch === wrappedFetch) window.fetch = originalFetch;
            if (XMLHttpRequest.prototype.open === wrappedOpen) XMLHttpRequest.prototype.open = originalOpen;
            if (XMLHttpRequest.prototype.send === wrappedSend) XMLHttpRequest.prototype.send = originalSend;
            for (const [xhr, listener] of listeners) xhr.removeEventListener('loadend', listener);
            listeners.clear();for(const cancel of pendingParses)cancel();pendingParses.clear();for (const reader of readers) void reader.cancel().catch(() => {}); readers.clear();
        };
        window.fetch = wrappedFetch; XMLHttpRequest.prototype.open = wrappedOpen; XMLHttpRequest.prototype.send = wrappedSend;
        timer = setTimeout(current.stop, Math.max(0, current.expiresAt - Date.now()));
        states.set(request.key, current); state = current;
    }
    if (!state || state.href !== location.href) return {ok: false, code: 'stale-handle'};
    formFacts(state);
    if (request.action === 'stop') { state.stop(); states.delete(request.key); }
    const outcome = state.count ? state.outcome : state.akamai ? 'akamai-replay' : state.form.invalid === 'true' ? 'rhf-invalid' : state.form.reset === 'true' ? 'rhf-reset' : 'no-request-observed';
    return {ok: true, result: {facts: [{id: 'login.request-count', value: state.count}, {id: 'login.observation', value: outcome as any}, {id: 'login.form-reset', value: state.form.reset as any}, {id: 'login.form-invalid', value: state.form.invalid as any}, {id: 'login.akamai-replay', value: state.akamai ? 'true' : 'false'}, ...(state.status === undefined ? [] : [{id: 'http.status', value: state.status}])], result: null, complete: state.limit === null, limit: state.limit}};
}
