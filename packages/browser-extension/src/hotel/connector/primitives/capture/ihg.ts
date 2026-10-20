declare const APIGEE_ENDPOINT: unknown, APIGEE_APIKEY_VALUE: unknown;
import type {CaptureContext, CaptureHooks, PageFacts} from '../capture-core.js';

/** IHG capture mechanics (C1b-4), composed with capture-core.ts by the
 * generated dispatcher for https://www.ihg.com documents only. Serialized
 * alone: type-only imports, every helper inside this function. APIGEE_* stay
 * free identifiers: read lexically inside try/catch to detect page bindings. */
export function ihgCapture(ctx: CaptureContext): CaptureHooks {
    const {request, out, own, path, registeredMethod, fact, truth, copy, wait, pageFacts, facts, privateRequestValues} = ctx;
    return {
        // B3-U: the registered `ihg.search-presentation` rule, only for the configuration SDK read
        // and the destinations/catalog/offers fetches of a results document (never ihg.account).
        // Primitive equality only: no page-replaceable method decides eligibility.
        readContinuity: () => (request.fetch ? request.source === 'ihg.destinations' || request.source === 'ihg.catalog' || request.source === 'ihg.offers' : request.source === 'ihg.configuration')
            ? {origin: 'https://www.ihg.com', path: '/hotels/us/en/find-hotels/hotel-search', query: ['qDest', 'qCiD', 'qCoD', 'qCiMy', 'qCoMy', 'qAdlt', 'qRms', 'qChld', 'qRtP'], registeredOnly: false, presentation: [['setPMCookies', 'true']] as const, ignorePresentation: false, addedAfter: [['setPMCookies', 'true']] as const, numberedFragment: false} : undefined,
        rootCheck: () => !!request.fetch&&request.href==='https://www.ihg.com/'&&['ihg.destinations','ihg.redirect'].includes(request.source),
        // The pre-split shared selector, kept byte-for-byte: each class selector costs page reads.
        renderedSelector: 'a.login-signin,a.login-signout,button,a,[role="button"]',
        headerFacts: (el, header, label, normalizedLabel, renderedText, seen) => {
            if (request.source.startsWith('ihg.')) {
                const name = label === null ? renderedText : normalizedLabel;
                seen.signin ||= !!header && el.matches('a.login-signin') && /^sign in(?: \/ join for free)?$/i.test(name ?? '');
                seen.fallback ||= !!header && el.matches('a.login-signin[aria-label="Account Home"]') && /^sign in(?: \/ join for free)?$/i.test(renderedText ?? '');
                seen.signout ||= !!header && el.matches('a.login-signout') && /^(sign out|log out)$/i.test(name ?? '');
            }
        },
        negativeForm: undefined,
        sdk: source => {
            if (source === 'ihg.account') {
                // de7e97e account-page:45–225, original account fixture matrix.
                // Fixed own-data lookups only; no new accessor authority.
                let first: PageFacts;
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
                        out.value=await wait(new Promise<unknown>((resolve,reject)=>{
                            let called=false;
                            callbackTimer=setTimeout(()=>{if(!called){called=true;resolve(expired);}},10000);
                            try{Reflect.apply(method,receiver,[{callback:(raw:unknown)=>{
                                if(called)return;called=true;callback='fulfilled';
                                try{resolve(copy({UID:own(raw,'UID'),isRegistered:own(raw,'isRegistered'),errorCode:own(raw,'errorCode')}));}
                                catch(error){reject(new Error(error instanceof Error&&error.message==='oversized'?'oversized':'incomplete'));}
                            }}]);}catch{if(!called){called=true;phase='call-before';resolve(undefined);}}
                        }));
                    }finally{clearTimeout(callbackTimer);}
                    if(out.value===expired){out.value=undefined;callback='callback-timeout';}
                    const last=pageFacts();
                    fact('header.after',last.header);fact('page.password-after',truth(last.password));
                    fact('page.refusal',truth(last.refusal));fact('page.challenge',truth(last.challenge));
                    if(last.refusal||last.challenge||last.password)return;
                    try{const same=own(window,'gigya')===sdk&&own(sdk,'accounts')===receiver;fact('sdk.receiver-same',truth(same));if(same)fact('sdk.method-same',truth(registeredMethod(receiver,'getAccountInfo')===method));}catch{phase='receiver-after';}
                };
                return {run: () => {
                    first=pageFacts();
                    fact('header.before',first.header);fact('page.password-before',truth(first.password));
                    return inspect();
                }, after: () => {
                    if(!facts.some(f=>f.id==='page.refusal'))fact('page.refusal',truth(first.refusal));
                    if(!facts.some(f=>f.id==='page.challenge'))fact('page.challenge',truth(first.challenge));
                    fact('sdk.error-phase',phase);fact('sdk.callback',callback);
                    fact('sdk.error-code',own(out.value,'errorCode')===0?'zero':own(out.value,'errorCode')===403005?'unauthorized':'other');fact('sdk.registered',truth(own(out.value,'isRegistered')));
                }};
            }
            if (source === 'ihg.configuration') return {run: () => {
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
                out.value=copy({IHG_Page:{Data:key!=null&&!validKey?{}:fields}});
                fact('config.present',truth(!!data));fact('config.own-data',truth(!!data));
                fact('config.endpoint-valid',truth(endpoint==='https://apis.ihg.com/'));
                fact('config.key-present',truth(typeof key==='string'));
                fact('config.readiness',invalid?'invalid':missing?'pending':'ready');
                let lexical = false;
                try { lexical = !('APIGEE_ENDPOINT' in window) && typeof APIGEE_ENDPOINT !== 'undefined' || !('APIGEE_APIKEY_VALUE' in window) && typeof APIGEE_APIKEY_VALUE !== 'undefined'; } catch { /* lexical TDZ is not an available binding */ }
                fact('config.lexical-only', truth(lexical));
                return undefined;
            }, after: undefined};
            return undefined;
        },
        prepareFetch: (rule, url, headers, input) => {
            if (rule.provider !== 'ihg') return undefined;
            // ihg.offers: an optional input `fieldset` (validated subset of the registered default)
            // replaces the default query value; it never reaches the request body.
            if (request.source === 'ihg.offers' && Object.hasOwn(input, 'fieldset')) {
                const allowed = String(rule.fixedQuery.fieldset ?? '').split(','), chosen = input.fieldset;
                delete input.fieldset;
                if (!Array.isArray(chosen) || chosen.some((field: unknown) => typeof field !== 'string' || !allowed.includes(field))) return 'unauthorized-endpoint';
                const fields = allowed.filter(field => chosen.includes(field));
                if (fields.length) url.searchParams.set('fieldset', fields.join(',')); else url.searchParams.delete('fieldset');
            }
            const retained=request.fetch!.configuration;
            if(retained&&request.source!=='ihg.catalog'||request.fetch!.continuation&&request.source!=='ihg.destinations')return 'unauthorized-endpoint';
            const endpoint = retained?.endpoint??own(window, 'APIGEE_ENDPOINT'), key = retained?.key??own(window, 'APIGEE_APIKEY_VALUE'), data = retained??path(window, ['IHG_Page', 'Data']);
            if (endpoint !== 'https://apis.ihg.com/' || typeof key !== 'string' || !key.length || key.length > 512 || /[\x00-\x1f\x7f]/.test(key)) return 'unauthorized-endpoint';
            if((retained||request.fetch!.continuation)&&(key.length<8||!key.trim()))return 'unauthorized-endpoint';
            privateRequestValues.push(key);
            headers['x-ihg-api-key'] = key;
            const brand = own(data, 'brand'), language = own(data, 'language'), country = own(data, 'country'), locale = own(data, 'locale');
            out.verifyPrivateSources = () => !!retained || request.fetch?.continuation==='ihg.destinations-catalog' || own(window, 'APIGEE_ENDPOINT') === endpoint && own(window, 'APIGEE_APIKEY_VALUE') === key && path(window, ['IHG_Page', 'Data']) === data && own(data, 'brand') === brand && own(data, 'language') === language && own(data, 'country') === country && own(data, 'locale') === locale;
            if (![brand, language, country].every(v => typeof v === 'string' && v.length > 0 && v.length <= 32 && /^[A-Za-z0-9_-]+$/.test(v)) || !(typeof locale === 'string' && (locale === 'us/en' && country === 'us' && language === 'en' || /^[A-Za-z0-9_-]{1,32}$/.test(locale)))) return 'unauthorized-endpoint';
            if (request.source === 'ihg.destinations' && input.chainCode !== brand || request.source === 'ihg.redirect' && (input.brandCode !== brand || input.localeCode !== language || input.regionCode !== country)) return 'unauthorized-endpoint';
            if(request.fetch!.continuation){out.configuration={endpoint,key,brand,language,country,locale};if(new TextEncoder().encode(JSON.stringify(out.configuration)).length>4096)return 'oversized';}
            if (request.source === 'ihg.catalog' || request.fetch!.continuation === 'ihg.destinations-catalog') {
                headers['ihg-language'] = language + '-' + country.toUpperCase();
                headers['content-type'] = 'application/json; charset=UTF-8';
            }
            if (request.source === 'ihg.offers' && !(country === 'us' && language === 'en')) headers['ihg-language'] = locale;
            return undefined;
        },
        statusOnlyCompleteness: undefined,
        afterFetch: undefined,
        responseFacts: undefined,
    };
}
