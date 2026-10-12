declare const APIGEE_ENDPOINT: unknown, APIGEE_APIKEY_VALUE: unknown;
import type {CapturedRead} from './projection.js';
import type {EndpointClass} from '../policy-schema.js';
import type {SdkOperation, EndpointId} from '../security-registry.js';

export interface PricingCacheSelection {value:string;origin:'existing'|'ephemeral'}
export interface CaptureRequest {
    href: string; origin: string; deadline: number;
    source: SdkOperation | EndpointId;
    fetch?: {rule: Omit<EndpointClass, 'input' | 'projection'>; input: Record<string, unknown>; query?: string; operationName?: string; originalOperationName?: string; maxBytes: number;
        bindings: {sink: string; value: unknown}[]; continuation?:'ihg.destinations-catalog'; configuration?:CapturedRead['configuration']; pricingCache?:PricingCacheSelection};
}
export type CaptureReply = {ok: true; capture: CapturedRead; pricingCache?:PricingCacheSelection} | {ok: false; code: 'document-changed' | 'unauthorized-origin' | 'unauthorized-endpoint' | 'timeout' | 'oversized' | 'network-error' | 'redirect-refused' | 'incomplete'; pricingCache?:PricingCacheSelection};

/** Fixed MAIN-world injection. Only connector-built data enters; no function,
 * callable path, arbitrary URL, header or script comes from an ordinary caller.
 * The return travels directly to the extension worker, never to the CLI. */
export async function captureHotelRead(request: CaptureRequest): Promise<CaptureReply> {
    const own = (v: unknown, key: string): any => { if (!v || !['object', 'function'].includes(typeof v)) return undefined; const d = Object.getOwnPropertyDescriptor(v, key); return d && Object.hasOwn(d, 'value') ? d.value : undefined; };
    const path = (v: unknown, keys: string[]): any => keys.reduce(own, v);
    const registeredMethod = (receiver: unknown, name: string): unknown => {
        let value = receiver;
        for (let depth = 0; value && typeof value === 'object' && depth < 8; depth++, value = Object.getPrototypeOf(value)) {
            const descriptor = Object.getOwnPropertyDescriptor(value, name);
            if (descriptor) return Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
        }
        return undefined;
    };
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
    const originalDocument = document;
    const checkRoot=!!request.fetch&&request.href==='https://www.ihg.com/'&&['ihg.destinations','ihg.redirect'].includes(request.source);
    const originalRoot=checkRoot?document.documentElement:undefined;
    const pinned = () => window === window.top && location.origin === request.origin && location.href === request.href;
    let pricingCache:PricingCacheSelection|undefined;
    const fail = (code: Extract<CaptureReply, {ok: false}>['code']): CaptureReply => ({ok: false, code, ...(pricingCache?{pricingCache}:{})});
    if (!pinned()) return fail('unauthorized-origin');
    if (Date.now() >= request.deadline) return fail('timeout');
    const facts: CapturedRead['facts'] = [];
    let configuration:CapturedRead['configuration'];
    const privateRequestValues:string[]=[];
    const fact = (id: string, value: any) => facts.push({id, value});
    const truth = (v: unknown) => v === true ? 'true' : v === false ? 'false' : v === undefined ? 'absent' : 'other';
    // Copy only own data, with bounded recursion and bytes, before yielding control.
    // Accessors/toJSON/functions/prototypes never enter a captured SDK result.
    let copyBytes = 0, copyNodes = 0;
    const copy = (v: unknown, depth = 0): any => {
        if (++copyNodes > 24000 || depth > 32) throw new Error('incomplete');
        copyBytes += 8; if (copyBytes > 65536) throw new Error('oversized');
        if (v === undefined) return undefined;
        if (v === null || typeof v === 'boolean' || typeof v === 'number') { copyBytes += 24; if (copyBytes > 65536) throw new Error('oversized'); return v; }
        if (typeof v === 'string') { copyBytes += new TextEncoder().encode(JSON.stringify(v)).length + 8; if (copyBytes > 65536) throw new Error('oversized'); return v; }
        if (typeof v !== 'object') return undefined;
        if (Array.isArray(v)) { copyBytes += v.length * 5 + 2; if (copyBytes > 65536) throw new Error('oversized'); if (v.length > 24000) throw new Error('incomplete'); return Array.from({length: v.length}, (_, i) => copy(own(v, String(i)), depth + 1)); }
        copyBytes += 2;
        const output: Record<string, unknown> = Object.create(null);
        const keys = Reflect.ownKeys(v);
        if (keys.length > 1024) throw new Error('incomplete');
        for (const key of keys) if (typeof key === 'string' && /^[A-Za-z_][A-Za-z_0-9-]{0,95}$/.test(key) && !['__proto__', 'constructor', 'prototype'].includes(key)) { copyBytes += new TextEncoder().encode(JSON.stringify(key)).length + 2; if (copyBytes > 65536) throw new Error('oversized'); output[key] = copy(own(v, key), depth + 1); }
        return output;
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = async <T>(promise: Promise<T>): Promise<T> => {
        try { return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), Math.max(0, request.deadline - Date.now())); })]); }
        finally { clearTimeout(timer); }
    };
    // Value-free visible facts use a bounded walk, never body textContent.
    const pageFacts = (mode: 'all' | 'refusal' | 'negative' | 'app' | 'form' = 'all') => {
        const seen = new Set<Node>(), formNodes: Element[] = [];
        const touch = (node: Node) => { if (Date.now() >= request.deadline) throw new Error('timeout'); if (!seen.has(node)) { if (seen.size >= 12000) throw new Error('incomplete'); seen.add(node); } };
        let password = false, signin = false, signout = false, fallback = false, refusal = false, challenge = false, app = false;
        const rendered = (root: Element): string | null => {
            let value = '';
            const visit = (node: Node, depth: number): boolean => {
                touch(node); if (depth > 64) throw new Error('incomplete');
                if (node.nodeType === 3) { const part = node.nodeValue ?? ''; if (value.length + part.length > 512) return false; value += part + ' '; return true; }
                if (node.nodeType !== 1) return true;
                const el = node as Element, style = getComputedStyle(el);
                if (el.hasAttribute('hidden') || el.hasAttribute('inert') || el.getAttribute('aria-hidden') === 'true' || style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility)) return true;
                if (el.matches('script,style,template,noscript,input,textarea,select,iframe,svg')) return false;
                for (const child of el.childNodes) if (!visit(child, depth + 1)) return false;
                return true;
            };
            if (!visit(root, 0)) return null;
            const normalized = value.normalize('NFKC').replace(/\s+/g, ' ').trim();
            return normalized.length <= 512 ? normalized : null;
        };
        const walker = document.createTreeWalker(document, 0xffffffff);
        let node: Node | null;
        while ((node = walker.nextNode())) {
            touch(node);
            if (node.nodeType !== 1) continue;
            const el = node as Element;
            if (mode === 'app') { app ||= el.matches('script#__NEXT_DATA__,script[src*="/_next/static/"]'); continue; }
            if (mode === 'refusal' && !el.matches('h1,h2,[role="alert"]')) continue;
            if (mode === 'negative' && !el.matches('input[type="password"],button,a,[role="button"]')) continue;
            let visible = el.getClientRects().length > 0, depth = 0;
            for (let p: Element | null = el; p && visible; p = p.parentElement) {
                touch(p); if (++depth > 64) throw new Error('incomplete');
                const style = getComputedStyle(p);
                if (p.hasAttribute('hidden') || p.hasAttribute('inert') || p.getAttribute('aria-hidden') === 'true' || style.display === 'none' || style.visibility === 'hidden') visible = false;
            }
            if (!visible) continue;
            if (mode === 'form') { formNodes.push(el); continue; }
            let text = '';
            for (const child of el.childNodes) { touch(child); if (child.nodeType === 3) { const value = child.nodeValue ?? ''; if (value.length + text.length > 512) { text = ''; break; } text += value; } }
            text = text.trim();
            password ||= el.matches('input[type="password"]');
            const header = el.closest('header,[role="banner"]');
            const label = el.getAttribute('aria-label'), renderedText = el.matches('a.login-signin,a.login-signout,button,a,[role="button"]') ? rendered(el) : null;
            const normalizedLabel = label !== null && label.length <= 512 ? label.normalize('NFKC').replace(/\s+/g, ' ').trim() : null;
            if (request.source.startsWith('ihg.')) {
                const name = label === null ? renderedText : normalizedLabel;
                signin ||= !!header && el.matches('a.login-signin') && /^sign in(?: \/ join for free)?$/i.test(name ?? '');
                fallback ||= !!header && el.matches('a.login-signin[aria-label="Account Home"]') && /^sign in(?: \/ join for free)?$/i.test(renderedText ?? '');
                signout ||= !!header && el.matches('a.login-signout') && /^(sign out|log out)$/i.test(name ?? '');
            } else if (request.source === 'hilton.session') {
                signin ||= el.matches('button,a,[role="button"]') && /^sign in$/i.test(renderedText ?? '');
            }
            refusal ||= el.matches('h1,h2,[role="alert"]') && /^(access denied|forbidden|something went wrong)$/i.test(text);
            challenge ||= el.matches('input[autocomplete="one-time-code"],iframe[title*="captcha" i],iframe[title*="challenge" i]') || el.matches('h1,h2,[role="alert"]') && /^(verify (?:your identity|you are human)|verification required)/i.test(text);
        }
        const negativeForm = mode === 'form' && location.pathname === '/en/hilton-honors/login/' && formNodes.some(password => {
            if (!password.matches('input[type="password"]')) return false;
            const form=password.closest('form');
            return !!form && formNodes.some(el=>form.contains(el)&&el.matches('input[type="text"],input[type="email"]')) && formNodes.some(el=>form.contains(el)&&(el.matches('input[type="submit"]')||el.tagName==='BUTTON'&&/^sign in$/i.test(rendered(el)??'')));
        });
        return {password, signin, refusal, challenge, app, negativeForm, header: signout && (signin || fallback) ? 'conflict' : signout ? 'sign-out' : signin ? 'sign-in' : fallback ? 'fallback' : 'none'};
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
    try {
        let value: unknown, before: unknown, after: unknown, bytes = 0;
        let verifyPrivateSources = () => true;
        if (!request.fetch) {
            if (request.source === 'hilton.session') {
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
                    if(window!==window.top||document!==originalDocument||location.origin!==request.origin)return;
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
                    value=copy({guest:{hhonors:{hhonorsNumber:member}}});
                };
                await inspect();fact('sdk.error-phase',phase);
            } else if (request.source === 'ihg.account') {
                // de7e97e account-page:45–225, original account fixture matrix.
                // Fixed own-data lookups only; no new accessor authority.
                const first=pageFacts();
                fact('header.before',first.header);fact('page.password-before',truth(first.password));
                let phase='none',callback='absent',sdk:any,receiver:any,method:any;
                const inspect=async()=>{
                    if(first.refusal||first.challenge||first.password)return;
                    try{sdk=own(window,'gigya');receiver=own(sdk,'accounts');method=registeredMethod(receiver,'getAccountInfo');}catch{phase='receiver-before';return;}
                    fact('sdk.receiver-before-kind',sdk===undefined?'absent':sdk===null?'null':typeof sdk==='object'?'object':'other');
                    fact('sdk.method-before-kind',method===undefined?'absent':method===null?'null':typeof method==='function'?'callable':'other');
                    fact('sdk.present',truth(sdk!==undefined&&sdk!==null));fact('sdk.callable',truth(typeof method==='function'));
                    if(method==null){if(sdk==null)fact('document.ready',document.readyState);return;}
                    if(typeof method!=='function')return;
                    const expired=Symbol('callback-timeout');let callbackTimer:ReturnType<typeof setTimeout>|undefined;
                    try{
                        value=await wait(new Promise<unknown>((resolve,reject)=>{
                            let called=false;
                            callbackTimer=setTimeout(()=>{if(!called){called=true;resolve(expired);}},10000);
                            try{Reflect.apply(method,receiver,[{callback:(raw:unknown)=>{
                                if(called)return;called=true;callback='fulfilled';
                                try{resolve(copy({UID:own(raw,'UID'),isRegistered:own(raw,'isRegistered'),errorCode:own(raw,'errorCode')}));}
                                catch(error){reject(new Error(error instanceof Error&&error.message==='oversized'?'oversized':'incomplete'));}
                            }}]);}catch{if(!called){called=true;phase='call-before';resolve(undefined);}}
                        }));
                    }finally{clearTimeout(callbackTimer);}
                    if(value===expired){value=undefined;callback='callback-timeout';}
                    const last=pageFacts();
                    fact('header.after',last.header);fact('page.password-after',truth(last.password));
                    fact('page.refusal',truth(last.refusal));fact('page.challenge',truth(last.challenge));
                    if(last.refusal||last.challenge||last.password)return;
                    try{const same=own(window,'gigya')===sdk&&own(sdk,'accounts')===receiver;fact('sdk.receiver-same',truth(same));if(same)fact('sdk.method-same',truth(registeredMethod(receiver,'getAccountInfo')===method));}catch{phase='receiver-after';}
                };
                await inspect();
                if(!facts.some(f=>f.id==='page.refusal'))fact('page.refusal',truth(first.refusal));
                if(!facts.some(f=>f.id==='page.challenge'))fact('page.challenge',truth(first.challenge));
                fact('sdk.error-phase',phase);fact('sdk.callback',callback);
                fact('sdk.error-code',own(value,'errorCode')===0?'zero':own(value,'errorCode')===403005?'unauthorized':'other');fact('sdk.registered',truth(own(value,'isRegistered')));
            } else if (request.source === 'hilton.native-metadata') {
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
                observe();
            } else if (request.source === 'hilton.configuration') {
                const env = own(window, '__ENV'), profiles = hiltonProfiles(env), name = own(env, 'APP_NAME');
                value = copy({APP_NAME: ['dx_auth2_app', 'dx_guests_app', 'dx_shop_search_app', 'dx-res-ui'].includes(name) ? name : undefined, APP_VER: own(env, 'APP_VER')});
                fact('config.present', truth(env !== undefined)); fact('config.own-data', truth(!!env && typeof env === 'object' && Object.getPrototypeOf(env) === Object.prototype));
                fact('native-config.kind', profiles.auth ? 'auth' : profiles.guests ? 'guests' : profiles.search ? 'search' : 'unsupported');
                for (const [profile, valid] of Object.entries(profiles)) fact('config.profile-' + profile, truth(valid));
            } else if (request.source === 'ihg.configuration') {
                // de7e97e search-page:160–209; original catalog config fixtures
                // distinguish missing readiness from malformed own descriptors.
                // One descriptor snapshot, no getter or private-key export.
                const slot=(owner:unknown,key:string)=>owner&&['object','function'].includes(typeof owner)?Object.getOwnPropertyDescriptor(owner,key):undefined;
                const raw=(descriptor:PropertyDescriptor|undefined)=>descriptor&&Object.hasOwn(descriptor,'value')?descriptor.value:undefined;
                const accessor=(descriptor:PropertyDescriptor|undefined)=>!!descriptor&&!Object.hasOwn(descriptor,'value');
                const blank=(v:unknown)=>v===undefined||v===null||typeof v==='string'&&v.trim()==='';
                const pageSlot=slot(window,'IHG_Page'),endpointSlot=slot(window,'APIGEE_ENDPOINT'),keySlot=slot(window,'APIGEE_APIKEY_VALUE');
                const page=raw(pageSlot),endpoint=raw(endpointSlot),key=raw(keySlot),fields:Record<string,unknown>={};
                let invalid=[pageSlot,endpointSlot,keySlot].some(accessor),missing=false,data:unknown;
                if(!invalid){
                    if(blank(page))missing=true;
                    else if(!['object','function'].includes(typeof page))invalid=true;
                    else{
                        const descriptor=slot(page,'Data');data=raw(descriptor);
                        if(accessor(descriptor))invalid=true;
                        else if(blank(data))missing=true;
                        else if(!['object','function'].includes(typeof data))invalid=true;
                        else for(const [name,max]of [['brand',32],['language',16],['country',16],['locale',32]]as const){
                            const descriptor=slot(data,name),v=raw(descriptor);fields[name]=v&&typeof v==='object'?(Array.isArray(v)?[]:{}):typeof v==='function'?undefined:v;
                            if(accessor(descriptor)){invalid=true;break;}
                            if(blank(v)){missing=true;continue;}
                            if(typeof v!=='string'||v.length>8192){invalid=true;break;}
                            const normalized=v.normalize('NFKC').replace(/\s+/g,' ').trim();
                            if(!normalized||normalized.length>max||/[\x00-\x1f\x7f<>]|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|authorization|password|passcode|credential|username)\s*[:=]/i.test(normalized)){invalid=true;break;}
                        }
                    }
                }
                if(blank(endpoint)||blank(key))missing=true;
                if(!blank(endpoint)&&endpoint!=='https://apis.ihg.com/')invalid=true;
                const validKey=typeof key==='string'&&key.length>=8&&key.length<=512&&!/[\x00-\x1f\x7f]/.test(key)&&!blank(key);
                if(!blank(key)&&!validKey)invalid=true;
                if(typeof key==='string'&&key.length<=512)privateRequestValues.push(key);
                // A malformed private key cannot safely supply a bounded exclusion
                // value. Suppress public fields instead of canonicalizing an
                // unbounded value or reflecting it through configuration text.
                value=copy({IHG_Page:{Data:key!=null&&!validKey?{}:fields}});
                fact('config.present',truth(!!data));fact('config.own-data',truth(!!data));
                fact('config.endpoint-valid',truth(endpoint==='https://apis.ihg.com/'));
                fact('config.key-present',truth(typeof key==='string'));
                fact('config.readiness',invalid?'invalid':missing?'pending':'ready');
                let lexical = false;
                try { lexical = !('APIGEE_ENDPOINT' in window) && typeof APIGEE_ENDPOINT !== 'undefined' || !('APIGEE_APIKEY_VALUE' in window) && typeof APIGEE_APIKEY_VALUE !== 'undefined'; } catch { /* lexical TDZ is not an available binding */ }
                fact('config.lexical-only', truth(lexical));
            } else return fail('unauthorized-endpoint');
            bytes = copyBytes;
        } else {
            const {rule, maxBytes, query, operationName} = request.fetch;
            if (rule.mode !== 'fetch' || rule.pageOrigin !== location.origin || rule.redirect !== 'error') return fail('unauthorized-endpoint');
            const url = new URL(rule.path, rule.origin), headers = {...rule.headers};
            const input = JSON.parse(JSON.stringify(request.fetch.input));
            for (const [key, v] of Object.entries(rule.fixedQuery)) url.searchParams.set(key, v);
            for (const binding of request.fetch.bindings) {
                const keys = binding.sink.split('.');
                if (keys.shift() !== 'variables' || keys.some(k => ['__proto__', 'constructor', 'prototype'].includes(k))) return fail('unauthorized-endpoint');
                let target = input;
                while (keys.length > 1) { const key = keys.shift()!; target = target[key] ??= {}; }
                target[keys[0]!] = binding.value;
            }
            if (rule.provider === 'hilton') {
                const env = own(window, '__ENV'), profiles = hiltonProfiles(env), pricing = ['hilton.availability', 'hilton.rooms', 'hilton.payment'].includes(request.source);
                const application = profiles.auth ? 'dx_auth2_app' : profiles.guests ? 'dx_guests_app' : profiles.search ? 'dx_shop_search_app' : null;
                if (pricing ? !profiles.pricing : request.source === 'hilton.catalog' ? !profiles.catalog : !application) return fail('unauthorized-endpoint');
                const keys = pricing ? ['DX_GRAPHQL_CLIENT_URI', 'APP_VER'] : request.source === 'hilton.catalog' ? ['APP_NAME', 'APP_VER', 'DX_GRAPHQL_CLIENT_URI', 'BROWSER_DX_GQL_URI'] : ['APP_NAME', 'DX_GRAPHQL_CLIENT_URI', 'DX_AUTH_APP_ID_OHW', 'DX_AUTH_API_CUSTOMER_APP_ID', ...(application === 'dx_shop_search_app' ? ['BROWSER_DX_GQL_URI'] : [])];
                const configStamp = keys.map(key => own(env, key));
                verifyPrivateSources = () => own(window, '__ENV') === env && keys.every((key, i) => own(env, key) === configStamp[i]);
                const app = pricing ? 'dx-res-ui' : request.source === 'hilton.catalog' ? 'dx_shop_search_app' : application!;
                url.searchParams.delete('operationName'); // Native order is part of the reviewed request trace.
                url.searchParams.set('appName', app);
                if (request.source !== 'hilton.guest') {
                    const version = own(env, 'APP_VER') ?? (pricing ? 'dx-res-ui:0.0.1' : 'dx_shop_search_app:0.0.1');
                    if (typeof version !== 'string' || version.length > 128 || /[\x00-\x1f\x7f]/.test(version)) return fail('unauthorized-endpoint');
                    url.searchParams.set('appVersion', version);
                }
                url.searchParams.set('operationName', operationName!);
                if (request.source !== 'hilton.guest') {
                    url.searchParams.set('originalOpName', request.fetch.originalOperationName ?? operationName!); url.searchParams.set('bl', 'en');
                }
                if (pricing) url.searchParams.set('ctyhocn', input.ctyhocn);
                before = {webGuestMetadata: metadata()};
                const meta = own(before, 'webGuestMetadata');
                if (own(meta, 'webGuestTokenType') !== 'user' || own(meta, 'userRealm') === 'corp' || !/^[1-9][0-9]{0,31}$/.test(String(own(meta, 'guestId')))) return fail('unauthorized-endpoint');
                if (request.source !== 'hilton.catalog') input.guestId = own(meta, 'guestId');
                if (['hilton.availability', 'hilton.rooms', 'hilton.payment'].includes(request.source)) {
                    pricingCache=request.fetch.pricingCache;
                    if(!pricingCache){
                        const cache=sessionStorage.getItem('ohwCacheId');
                        if(cache!==null&&(typeof cache!=='string'||!/^[A-Za-z0-9-]{1,128}$/.test(cache)))return fail('unauthorized-endpoint');
                        pricingCache={value:cache??crypto.randomUUID(),origin:cache===null?'ephemeral':'existing'};
                    }
                    if(!/^[A-Za-z0-9-]{1,128}$/.test(pricingCache.value)||!['existing','ephemeral'].includes(pricingCache.origin))return fail('unauthorized-endpoint');
                    input.cacheId=pricingCache.value;privateRequestValues.push(pricingCache.value);
                    fact('cache.origin',pricingCache.origin);
                }
            } else if (rule.provider === 'ihg') {
                const retained=request.fetch.configuration;
                if(retained&&request.source!=='ihg.catalog'||request.fetch.continuation&&request.source!=='ihg.destinations')return fail('unauthorized-endpoint');
                const endpoint = retained?.endpoint??own(window, 'APIGEE_ENDPOINT'), key = retained?.key??own(window, 'APIGEE_APIKEY_VALUE'), data = retained??path(window, ['IHG_Page', 'Data']);
                if (endpoint !== 'https://apis.ihg.com/' || typeof key !== 'string' || !key.length || key.length > 512 || /[\x00-\x1f\x7f]/.test(key)) return fail('unauthorized-endpoint');
                if((retained||request.fetch.continuation)&&(key.length<8||!key.trim()))return fail('unauthorized-endpoint');
                privateRequestValues.push(key);
                headers['x-ihg-api-key'] = key;
                const brand = own(data, 'brand'), language = own(data, 'language'), country = own(data, 'country'), locale = own(data, 'locale');
                verifyPrivateSources = () => !!retained || request.fetch?.continuation==='ihg.destinations-catalog' || own(window, 'APIGEE_ENDPOINT') === endpoint && own(window, 'APIGEE_APIKEY_VALUE') === key && path(window, ['IHG_Page', 'Data']) === data && own(data, 'brand') === brand && own(data, 'language') === language && own(data, 'country') === country && own(data, 'locale') === locale;
                if (![brand, language, country].every(v => typeof v === 'string' && v.length > 0 && v.length <= 32 && /^[A-Za-z0-9_-]+$/.test(v)) || !(typeof locale === 'string' && (locale === 'us/en' && country === 'us' && language === 'en' || /^[A-Za-z0-9_-]{1,32}$/.test(locale)))) return fail('unauthorized-endpoint');
                if (request.source === 'ihg.destinations' && input.chainCode !== brand || request.source === 'ihg.redirect' && (input.brandCode !== brand || input.localeCode !== language || input.regionCode !== country)) return fail('unauthorized-endpoint');
                if(request.fetch.continuation){configuration={endpoint,key,brand,language,country,locale};if(new TextEncoder().encode(JSON.stringify(configuration)).length>4096)return fail('oversized');}
                if (request.source === 'ihg.catalog' || request.fetch.continuation === 'ihg.destinations-catalog') {
                    headers['ihg-language'] = language + '-' + country.toUpperCase();
                    headers['content-type'] = 'application/json; charset=UTF-8';
                }
                if (request.source === 'ihg.offers' && !(country === 'us' && language === 'en')) headers['ihg-language'] = locale;
            }
            if (rule.method === 'GET') for (const [key, v] of Object.entries(input)) url.searchParams.set(key, String(v));
            if (url.origin !== rule.origin || url.pathname !== rule.path || url.username || url.password || url.hash || [...url.searchParams.keys()].some(k => !rule.queryKeys.includes(k))) return fail('unauthorized-endpoint');
            if (!pinned()) return fail('document-changed');
            if(Date.now()>=request.deadline)return fail('timeout');
            const controller = new AbortController(), onHide = () => controller.abort();
            timer = setTimeout(() => controller.abort(), Math.max(0, request.deadline - Date.now()));
            addEventListener('pagehide', onHide, {once: true});
            let reader: ReadableStreamDefaultReader<Uint8Array> | undefined, response: Response | undefined, responseBody:ReadableStream<Uint8Array>|null|undefined, statusOnly=false;
            try {
                response = await fetch(url.href, {method: rule.method, credentials: rule.credentials, cache: 'no-store', redirect: 'error', headers, signal: controller.signal,
                    ...(rule.method === 'POST' ? {body: JSON.stringify(query ? {query, operationName, variables: input} : input)} : {})});
                if (response.redirected || response.type === 'opaqueredirect' || response.status >= 300 && response.status < 400 || response.url && response.url !== url.href) return fail('redirect-refused');
                const status=response.status;
                fact('http.status',status);
                // Exact native endpoint status gates: no body/header inspection
                // on statuses whose provider reader consumes only status. No
                // response identity or request metadata proof is manufactured.
                statusOnly=rule.bodyStatus==='200'?status!==200:rule.bodyStatus==='2xx'?(status<200||status>=300):false;
                if(statusOnly){value=undefined;before=undefined;configuration=undefined;fact('response.json','absent');}
                else {
                const declared = rule.contentLength === 'streamed-only' ? null : response.headers.get('content-length');
                if (declared && (!/^[0-9]+$/.test(declared) || Number(declared) > maxBytes)) { controller.abort(); return fail('oversized'); }
                const completeness=response.headers.get('dx-completeness');
                fact('response.complete',completeness==='0'?'false':'true');
                if(rule.provider==='hilton'&&completeness==='0'){statusOnly=true;value=undefined;before=undefined;fact('response.json','absent');}
                else {
                const mime=response.headers.get('content-type');
                // IHG's reviewed JSON readers accept absent MIME. This applies
                // only to the four explicitly registered IHG endpoint recipes;
                // body bytes still require fatal UTF-8 and strict JSON parsing.
                responseBody=response.body;
                if (!responseBody || !/^application\/(?:[a-z0-9.+-]+\+)?json\b/i.test(mime ?? '') && !(rule.responseMime==='json-or-absent'&&(mime===null||mime===''))) {
                    fact('response.json', 'false'); value = undefined;
                } else {
                    reader = responseBody.getReader();
                    const decoder = new TextDecoder('utf-8', {fatal: true}); let text = '';
                    while (true) {
                        const part = await reader.read();
                        if (Date.now() >= request.deadline) return fail('timeout');
                        if (part.done) break;
                        bytes += part.value.byteLength;
                        if (bytes > maxBytes) { controller.abort(); void reader.cancel().catch(() => {}); return fail('oversized'); }
                        text += decoder.decode(part.value, {stream: true});
                    }
                    text += decoder.decode();
                    try { value = JSON.parse(text); fact('response.json', 'true'); } catch { fact('response.json', 'false'); }
                }
                }
                }
            } finally { clearTimeout(timer); controller.abort(); removeEventListener('pagehide', onHide); if (reader) void reader.cancel().catch(() => {}); else if (responseBody) void responseBody.cancel().catch(() => {}); }
            if (!statusOnly && rule.provider === 'hilton') {
                after = {webGuestMetadata: metadata()};
                const b = own(before, 'webGuestMetadata'), a = own(after, 'webGuestMetadata');
                // Native account fixtures accept number/string representations
                // of the same decimal guest ID, but require the exact token and
                // realm to survive the request. No raw identity leaves this fact.
                const guest=(v:unknown)=>typeof v==='string'&&/^[1-9][0-9]{0,31}$/.test(v)?v:typeof v==='number'&&Number.isSafeInteger(v)&&v>0?String(v):null;
                const beforeGuest=guest(own(b,'guestId')),afterGuest=guest(own(a,'guestId'));
                fact('metadata.before-after-equal',beforeGuest!==null&&beforeGuest===afterGuest&&own(b,'webGuestTokenType')===own(a,'webGuestTokenType')&&own(b,'userRealm')===own(a,'userRealm')?'equal':'different');
                fact('metadata.user-token', truth(own(b, 'webGuestTokenType') === 'user' && own(a, 'webGuestTokenType') === 'user'));
                fact('metadata.non-corporate', truth(own(b, 'userRealm') !== 'corp' && own(a, 'userRealm') !== 'corp'));
                // GraphQL aliases are resolved by the worker's validated document.
            }
            if (!statusOnly && query) {
                const errors = own(value, 'errors'); fact('graphql.errors', truth(Array.isArray(errors) && errors.length > 0));
                // Fixed envelope/HTTP-equivalent facts consumed by Hilton
                // account-page:429 and search-page:487–504 (d30a7c4). Preserve
                // malformed envelopes and first-error order, never raw messages.
                fact('graphql.errors-shape',errors===undefined?'absent':errors===null?'null':Array.isArray(errors)?'array':typeof errors);
                if (Array.isArray(errors) && errors.length > 24000) return fail('incomplete');
                let status: number | 'none' = 'none';
                if (Array.isArray(errors)) for (const error of errors) {
                    const code = path(error,['extensions','code']);
                    if ([401,403,429,'401','403','429'].includes(code)) { status = Number(code); break; }
                }
                fact('graphql.error-status',status);
                const denied = Array.isArray(errors) && errors.slice(0, 64).some(e => ['UNAUTHENTICATED', 'FORBIDDEN', 'ACCESS_DENIED'].includes(path(e, ['extensions', 'code'])));
                fact('graphql.denial', truth(denied));
            }
            if (!statusOnly && request.source === 'marriott.session') {
                fact('session.authenticated', truth(own(value, 'authenticated')));
                for (const [id, keys] of [['session.data-mem-state', ['data', 'AriesCommon', 'memState']], ['session.cache-mem-state', ['cacheData', 'data', 'AriesCommon', 'memState']]] as const) {
                    const v = path(value, [...keys]); fact(id, v === undefined ? 'absent' : v === 'authenticated' ? 'authenticated' : v === 'REMEMBERED_STATE' || v === 'remembered' ? 'remembered' : v === 'UNAUTHENTICATED' || v === 'unauthenticated' ? 'unauthenticated' : 'other');
                }
                // Native unavailable diagnostics: account-page:195–204 at
                // 27d525f. Only these two already-read paths, fixed classes,
                // no values or additional identity comparison authority.
                for(const [prefix,keys] of [['data',['data']],['cache',['cacheData','data']]] as const){
                    const consumer=path(value,[...keys,'consumerID']),mem=path(value,[...keys,'AriesCommon','memState']);
                    fact('session.'+prefix+'-consumer-class',consumer===undefined?'absent':consumer===null?'null':typeof consumer==='string'?consumer===''?'empty':consumer.length<=64&&!/[\x00-\x1f\x7f]/.test(consumer)?'string':'other':typeof consumer==='number'?'number':'other');
                    fact('session.'+prefix+'-mem-state-exact',mem===undefined?'absent':['authenticated','remembered','unauthenticated'].includes(mem)?mem:'other');
                }
                const a = path(value, ['data', 'consumerID']), b = path(value, ['cacheData', 'data', 'consumerID']);
                fact('session.consumer-paths-equal', a === undefined || b === undefined ? 'absent' : a === b ? 'equal' : 'different');
            }
            if (!statusOnly && request.source === 'marriott.identity') { const status = own(value, 'status'); fact('identity.status', status === undefined ? 'absent' : typeof status === 'string' && status.toLowerCase() === 'success' ? 'success' : 'other'); }
        }
        if (window !== window.top || document !== originalDocument || location.origin !== request.origin || !verifyPrivateSources()) return fail('document-changed');
        if (Date.now() >= request.deadline) return fail('timeout');
        if (location.href.length > 8192 || new TextEncoder().encode(JSON.stringify(location.href)).length > 32768) return fail('oversized');
        if(checkRoot)fact('document.root-same',document.documentElement===originalRoot?'true':'false');
        fact('document.same', 'true');
        return {ok: true, ...(pricingCache?{pricingCache}:{}), capture: {value, href: location.href, before, after, ...(configuration?{configuration,configurationExpiresAt:request.deadline}:{}), ...(privateRequestValues.length?{privateRequestValues}:{}), facts, complete: true, limit: null, capturedAt: Date.now(), bytes}};
    } catch (error) {
        // Only our fixed sentinel messages are interpreted; never serialize errors.
        if (Date.now() >= request.deadline) return fail('timeout');
        if (error instanceof Error && error.message === 'oversized') return fail('oversized');
        if (error instanceof Error && error.message === 'incomplete') return fail('incomplete');
        return fail('network-error');
    } finally { clearTimeout(timer); }
}
