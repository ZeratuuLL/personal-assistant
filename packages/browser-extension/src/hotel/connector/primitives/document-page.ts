import type {AuthorityClass} from '../policy-schema.js';
import type {AuthorityId} from '../security-registry.js';
import type {ErrorCode, Handle, Results} from '../contract.js';

export interface DocumentRequest {
    operation: 'pin' | 'rebase' | 'release' | 'url.link' | 'url.navigate' | 'destination.observe' | 'document.probe' | 'document.extract' | 'document.snapshot' | 'document.wait' | 'public.click' | 'public.fill' | 'document.scroll';
    owner: string; document: Handle & {kind: 'document'}; href: string; origin: string; deadline: number;
    authority?: AuthorityId; rule?: AuthorityClass; observeRule?: AuthorityClass; allowRoomReacquisition?: boolean;
    params: Record<string, any>;
    maxNodes: number; maxRows: number; maxBytes: number;
}
export type DocumentReply = {ok: true; result: any; handles: (Handle & {kind: 'node'})[]} | {ok: false; code: ErrorCode};

/** Fixed ISOLATED-world injection. This function is serialized alone; keep all
 * helpers inside it. The page cannot see the node/action/write ledger. Every
 * guard and its effect run synchronously in this invocation, without an await. */
export function hotelDocumentPrimitive(request: DocumentRequest, afterFocus = false): DocumentReply {
    type NodeRef = {node: Element; authority: string; context?: unknown; room?: {name: string; outside: number; capturedAt: number; armed: boolean; taxes: boolean | null; points: boolean | null}};
    type State = {document: Document; href: string; nodes: Map<string, NodeRef>; written: WeakSet<Element>; echoWrites: Set<string>; actions: Map<string, {fingerprint: string; result?: any}>;
        destination?: Element; destinationReacquisitions: number; ownDestination?: {node:Element; value:string; selected?:string; before?:string; clicked?:boolean}};
    const scope = globalThis as typeof globalThis & {__hotelConnectorDocumentsV1?: Map<string, State>; __hotelConnectorWritesV1?: WeakSet<Element>; __hotelConnectorEchoWritesV1?: Set<string>};
    const store = scope.__hotelConnectorDocumentsV1 ??= new Map<string, State>();
    const key = request.owner + ':' + request.document.id;
    const fail = (code: ErrorCode): DocumentReply => ({ok: false, code});
    // This read-only recipe is already registered for the pinned Marriott
    // results document. All decoded per-key value lists remain identical;
    // only its two exact presentation pairs and bounded numbered hash may vary.
    const presentationRead=request.operation==='document.probe'&&request.params.facts.some((id:string)=>['marriott.destination-hint','marriott.rate-hint','navigation.response-status','marriott.results-state'].includes(id));
    let checkedHref=request.href;
    const equivalentPresentation=(href:string)=>{
        try {
            const parse=(raw:string)=>{
                if(!raw||raw.length>8192||/[\x00-\x20\x7f]/.test(raw))throw 0;
                decodeURIComponent(raw);const u=new URL(raw),hash=raw.indexOf('#');
                if(u.origin!=='https://www.marriott.com'||u.pathname!=='/search/findHotels.mi'||u.username||u.password||hash>=0&&!/^#\/[0-9]+\/$/.test(raw.slice(hash)))throw 0;
                const query=raw.split('#',1)[0]!.split('?').slice(1).join('?'),parts=query?query.split('&'):[];
                if(parts.length>128)throw 0;const values=new Map<string,string[]>();
                for(const part of parts){const at=part.indexOf('='),decode=(v:string)=>decodeURIComponent(v.replace(/\+/g,' ')),key=decode(at<0?part:part.slice(0,at)),value=decode(at<0?'':part.slice(at+1));const list=values.get(key)??[];list.push(value);values.set(key,list);}
                for(const [key,expected]of [['deviceType','desktop-web'],['view','list']]){const list=values.get(key!);if(list&&(list.length!==1||list[0]!==expected))throw 0;values.delete(key!);}
                return values;
            };
            const before=parse(request.href),after=parse(href);
            return before.size===after.size&&[...before].every(([key,list])=>JSON.stringify(list)===JSON.stringify(after.get(key)));
        }catch{return false;}
    };
    const check = () => {
        if (Date.now() >= request.deadline) throw 'timeout';
        if (window !== window.top || location.origin !== request.origin) throw 'unauthorized-origin';
        if (location.href !== request.href && location.href !== checkedHref) {
            if(!presentationRead||!equivalentPresentation(location.href))throw 'document-changed';
            checkedHref=location.href;
        }
    };
    let visited = 0, limit: 'nodes' | 'rows' | 'bytes' | 'time' | null = null;
    try {
        check();
        if (request.operation === 'release') { store.delete(key); return {ok: true, result: {}, handles: []}; }
        if (request.operation === 'pin') {
            if (store.size >= 2048 && !store.has(key)) return fail('buffer-exhausted');
            store.set(key, {document, href: location.href, nodes: new Map(), written: scope.__hotelConnectorWritesV1 ??= new WeakSet(), echoWrites: scope.__hotelConnectorEchoWritesV1 ??= new Set(), actions: new Map(), destinationReacquisitions: 0});
            return {ok: true, result: {ready: document.readyState}, handles: []};
        }
        const state = store.get(key);
        if (!state || state.document !== document) return fail('document-changed');
        if (request.operation === 'rebase') {
            if (state.href !== request.params.previousHref) return fail('document-changed');
            state.href = location.href; // Preserve nodes, writes, echo taint and action IDs.
            return {ok: true, result: {}, handles: []};
        }
        if (state.href !== location.href) return fail('document-changed');
        const p = {...request.params}, rule = request.rule, authority = request.authority;
        const navigate = () => {
            // Private N3/N2 handoff only: no caller URL or code enters this
            // operation. The worker validated the recipe and consumed its handle.
            const target = new URL(p.href);
            if (p.href.length > 8192 || target.origin !== request.origin || target.username || target.password || p.href.includes('#')) throw 'guard-failed';
            check();
            if (state.actions.has(p.actionId)) throw 'effect-unknown';
            state.actions.set(p.actionId, {fingerprint: JSON.stringify(['url.navigate', p])});
            location.assign(p.href);
            return {ok:true as const,handles:[],result:{actionId:p.actionId,effect:'performed',document:request.document}};
        };
        if (request.operation === 'url.navigate' && !p.node) return navigate();
        if (request.operation === 'url.link' || request.operation === 'url.navigate') {
            const ref = state.nodes.get(p.node?.id);
            if (!ref || ref.authority !== 'marriott.rate-link') return fail('stale-handle');
            p.context = ref.context;
        }
        const effect = ['public.click', 'public.fill', 'document.scroll'].includes(request.operation);
        const fingerprint = JSON.stringify([request.operation, p, authority]);
        const prior = effect ? state.actions.get(p.actionId) : undefined;
        if (prior && !afterFocus) return prior.fingerprint === fingerprint && prior.result ? {ok: true, result: prior.result, handles: []} : fail('effect-unknown');
        const elements: Element[] = [], seen = new Set<Node>();
        const touch = (node: Node) => {
            if (!seen.has(node)) { if (visited >= request.maxNodes) { limit = 'nodes'; throw 'incomplete'; } seen.add(node); visited++; }
            check();
        };
        // TreeWalker advances one node at a time. No querySelectorAll/textContent
        // over the unbounded document, even to decide whether a selector is safe.
        const invocationRoot=document.documentElement;
        const walker = document.createTreeWalker(document, 0xffffffff);
        let next: Node | null;
        while ((next = walker.nextNode())) { touch(next); if (next.nodeType === 1) elements.push(next as Element); }
        const clean = (v: string, max = 8192) => v.length <= max && !/https?:\/\/|\/(?:search|reservation|hotels)\/[^\s]*\?/i.test(v) && !/[\x00-\x1f\x7f<>]|\bbearer\s|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|\b(?:token|secret|password|passcode|credential)\b|\b(?:member|account|consumer|guest|loyalty)[\s_-]*(?:id|number|no\.?)[\s:=#]+\S+|\b[A-Za-z0-9_-]{40,}\b/i.test(v) && !/[A-Za-z0-9.+_-]@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(v);
        const norm = (text: string) => text.replace(/\s+/g, ' ').trim();
        const ancestors = (el: Element): Element[] => {
            const result: Element[] = [];
            for (let node: Element | null = el; node; node = node.parentElement) {
                touch(node); if (result.length >= 64) { limit = 'nodes'; throw 'incomplete'; } result.push(node);
            }
            return result;
        };
        const visibility = new Map<Element, boolean>();
        const computeVisible = (el: Element) => el.isConnected && el.ownerDocument === document && el.getClientRects().length > 0 && ancestors(el).every(node => {
            const style = getComputedStyle(node);
            return !node.hasAttribute('hidden') && !node.hasAttribute('inert') && node.getAttribute('aria-hidden') !== 'true' && style.display !== 'none' && !['hidden', 'collapse'].includes(style.visibility);
        });
        const visible = (el: Element): boolean => {
            if (!visibility.has(el)) { try { visibility.set(el, computeVisible(el)); } catch(error) { if(error!=='incomplete'||!['document.extract','document.snapshot'].includes(request.operation))throw error;visibility.set(el,false); } }
            return visibility.get(el)!;
        };
        const metadataRaw = (el: Element) => ['id', 'class', 'name', 'autocomplete', 'aria-label', 'role', 'data-testid'].map(k => el.getAttribute(k) ?? '').join(' ');
        const metadata = (el: Element) => metadataRaw(el).replace(/([a-z])([A-Z])/g, '$1-$2');
        const privateIdentityMetadata = (el: Element) => {
            if (el.attributes.length > 64) { limit = 'nodes'; throw 'incomplete'; }
            return /(?:account|member|guest|consumer|loyalty)[\s_-]*(?:id|number|no)(?:$|[\s_-])|(?:profile|account)[\s_-]*name/i.test(metadata(el)) || el.getAttributeNames().some(name => /(?:account|member|guest|consumer|loyalty)[_-]*(?:id|number|no)|profile[_-]*name/i.test(name));
        };
        const sensitive = (el: Element) => privateIdentityMetadata(el) || el.matches('textarea,input[type="password"],input[type="email"],input[type="tel"],input[type="file"],input[type="hidden"]') ||
            /(?:password|passwd|username|email|one-time-code|cc-|credit-card|card-number|cardholder|consumer.?id|member.?number|loyalty.?number|address-line|postal-code|given-name|family-name|current-password|new-password|billing|security-code)/i.test(metadata(el));
        const privateRegion = (el: Element) => /(?:^|[\s_-])(?:account|profile|member|consumer|loyalty|personal|saved|recent|history|payment|checkout|confirmation|receipt|booking|guest-information)(?:$|[\s_-])/i.test(metadata(el));
        const associatedForm = (el: Element): HTMLFormElement | null => 'form' in el ? (el as HTMLInputElement).form : ancestors(el).find(n => n.tagName === 'FORM') as HTMLFormElement ?? null;
        const formSafe = (el: Element) => {
            const form = associatedForm(el);
            return !form || elements.filter(n => associatedForm(n) === form || form.contains(n)).every(n => !sensitive(n) && !privateRegion(n));
        };
        const ownSafe = (el: Element) => {
            if (!visible(el) || sensitive(el) || el.matches('script,style,template,noscript,iframe,svg,object,embed')) return false;
            if (privateRegion(el) && !(authority === 'ihg.sign-in-entry' && el.matches('a.login-signin'))) return false;
            return true;
        };
        const safe = (el: Element) => visible(el) && ancestors(el).every(n => ownSafe(n)) && formSafe(el);
        const textCache = new Map<Element, string | null>();
        const text = (el: Element): string | null => {
            if (textCache.has(el)) return textCache.get(el)!;
            if (!safe(el)) return null;
            let result = '';
            const walk = (node: Node, depth: number): boolean => {
                touch(node); if (depth > 64) { limit = 'nodes'; throw 'incomplete'; }
                if (node.nodeType === 3) { const v = node.nodeValue ?? ''; if (v.length + result.length > 8192) { limit = 'bytes'; return false; } if (!clean(norm(v))) return false; result += v; return true; }
                if (node.nodeType !== 1 || !ownSafe(node as Element) || (node as Element).matches('input,textarea,select')) return false;
                for (const child of node.childNodes) if (!walk(child, depth + 1)) return false;
                return true;
            };
            const value = walk(el, 0) ? norm(result) : null;
            const allowed = value !== null && clean(value) ? value : null;
            textCache.set(el, allowed); return allowed;
        };
        const label = (el: Element): string | null => {
            const ids = el.getAttribute('aria-labelledby');
            if (ids) {
                const references = ids.split(/\s+/); if (references.length > 8) return null;
                const labels = references.map(id => elements.filter(n => n.id === id));
                if (labels.some(list => list.length !== 1)) return null;
                const values = labels.map(list => text(list[0]!));
                return values.some(v => v === null) ? null : norm(values.join(' '));
            }
            const named = el.getAttribute('aria-label');
            if (named !== null) return clean(named, 256) ? norm(named) : null;
            if (el.tagName === 'INPUT') {
                const labels = [...((el as HTMLInputElement).labels ?? [])];
                const values = labels.map(n => text(n));
                return values.length && values.every(v => v !== null) ? norm(values.join(' ')) : null;
            }
            return text(el);
        };
        const nativeValue = (el: Element) => Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.get!.call(el) as string;
        const nativeChecked = (el: Element) => Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')!.get!.call(el) as boolean;
        const enabled = (el: Element) => !(el as HTMLInputElement).disabled && el.getAttribute('aria-disabled') !== 'true' && !ancestors(el).some(n => n.tagName === 'FIELDSET' && n.hasAttribute('disabled'));
        const all = (selector: string) => elements.filter(n => n.matches(selector) && visible(n));
        // Exact native IHG fallback: rendered Sign In may contain hidden
        // duplicate/private spans. This boolean never exports their contents.
        const ihgSigninKind=(el:Element):'sign-in'|'fallback'|'none'=>{
            const name=el.getAttribute('aria-label');if(name!==null&&name.length>256)return 'none';
            if(/^sign in(?: \/ join for free)?$/i.test(name===null?(text(el)??''):norm(name)))return 'sign-in';
            if(name===null||norm(name)!=='Account Home')return 'none';
            let rendered='';
            const walk=(node:Node,depth:number):boolean=>{
                touch(node);if(depth>64){limit='nodes';throw 'incomplete';}
                if(node.nodeType===3){const part=node.nodeValue??'';if(rendered.length+part.length>512){limit='bytes';throw 'incomplete';}rendered+=part+' ';return true;}
                if(node.nodeType!==1)return true;const n=node as Element,style=getComputedStyle(n);
                if(n.hasAttribute('hidden')||n.hasAttribute('inert')||n.getAttribute('aria-hidden')==='true'||style.display==='none'||['hidden','collapse'].includes(style.visibility))return true;
                if(n.matches('script,style,template,noscript,input,textarea,select,iframe,svg'))return false;
                for(const child of n.childNodes)if(!walk(child,depth+1))return false;return true;
            };
            return walk(el,0)&&/^sign in(?: \/ join for free)?$/i.test(norm(rendered))?'fallback':'none';
        };
        const ihgHeader=()=>{
            if(request.origin!=='https://www.ihg.com'||location.pathname!=='/hotels/us/en/reservation')throw 'unauthorized-origin';
            let signin=false,fallback=false,signout=false;
            for(const el of all('a.login-signin,a.login-signout')){
                if(!ancestors(el).some(n=>n.matches('header,[role="banner"]')&&visible(n)))continue;
                if(el.matches('a.login-signin')){const kind=ihgSigninKind(el);signin||=kind==='sign-in';fallback||=kind==='fallback';}
                if(el.matches('a.login-signout')){const name=el.getAttribute('aria-label');if(name===null||name.length<=256)signout||=/^(sign out|log out)$/i.test(norm(name??text(el)??''));}
            }
            return signout&&(signin||fallback)?'conflict':signout?'sign-out':signin?'sign-in':fallback?'fallback':'none';
        };
        // Ruling 2: closed diagnostic facts for the existing Hilton form reader.
        // This private classifier grants no generic extraction/fill/submit right.
        const hiltonLoginFacts = () => {
            const result=(shape:string,submit='none',settled=true)=>({shape,submit,settled});
            if(location.origin!=='https://www.hilton.com')return result('none');
            if(document.readyState!=='complete')return result('none','none',false);
            const diagnosticText=(root:Element):string|null=>{
                let value='';
                const visit=(node:Node,depth:number):boolean=>{
                    touch(node);if(depth>64)throw 'incomplete';
                    if(node.nodeType===3){value+=node.nodeValue??'';return value.length<=512;}
                    if(node.nodeType!==1)return true;
                    const el=node as Element;if(!visible(el)||el.matches('script,style,input,textarea,select,iframe,svg'))return false;
                    return [...el.childNodes].every(n=>visit(n,depth+1));
                };
                return visit(root,0)?norm(value):null;
            };
            if(elements.some(el=>visible(el)&&el.matches('h1,h2,[role="alert"]')&&/^(Access Denied|SOMETHING WENT WRONG)$/i.test(diagnosticText(el)??'')))return result('denied');
            if(elements.some(el=>visible(el)&&(el.tagName==='INPUT'&&(/one-time-code/i.test(el.getAttribute('autocomplete')??'')||/(otp|verification|security)[-_ ]?code/i.test((el.getAttribute('name')??'')+' '+el.id))||/(captcha|challenge|recaptcha|hcaptcha)/i.test((el.getAttribute('src')??'')+' '+el.id+' '+el.getAttribute('class')))))return result('challenge');
            if(location.origin!=='https://www.hilton.com'||location.pathname!=='/en/hilton-honors/login/'||!elements.some(el=>el.matches('script#__NEXT_DATA__,script[src*="/_next/static/"]')))return result('none');
            const userSelector='input[type="text"][name="username"],input[type="email"][name="username"],input[type="text"][autocomplete="username"],input[type="email"][autocomplete="username"],input[type="email"][name="email"]';
            const forms=elements.filter(form=>form.tagName==='FORM'&&visible(form)&&elements.some(el=>form.contains(el)&&(el.matches(userSelector)&&visible(el)||el.matches('input[type="password"]'))));
            if(!forms.length)return result('none');if(forms.length!==1)return result('ambiguous','multiple');
            const form=forms[0]!, inside=elements.filter(el=>form.contains(el)),controls=inside.filter(el=>el.matches('button[type="submit"],input[type="submit"]')&&visible(el));
            const names=Object.getOwnPropertyNames(form);if(names.length>1024)throw 'incomplete';
            const react=names.some(key=>{
                if(!key.startsWith('__reactProps$'))return false;
                const d=Object.getOwnPropertyDescriptor(form,key);if(!d||!Object.hasOwn(d,'value')||!d.value||typeof d.value!=='object')return false;
                const submit=Object.getOwnPropertyDescriptor(d.value,'onSubmit');return !!submit&&Object.hasOwn(submit,'value')&&typeof submit.value==='function';
            });
            const sameOrigin=(raw:string|null)=>{try{const u=new URL(raw||location.href,document.baseURI);return u.origin==='https://www.hilton.com'&&!u.username&&!u.password}catch{return false}};
            const ownTarget=(raw:string|null)=>!raw||raw==='_self';
            let submit='none';
            if(controls.length>1)submit='multiple';
            else if(controls.length===1){
                const control=controls[0]!;
                // Only the exact native submit control can be classified; its
                // label is never returned and grants no action authority.
                const raw=control.tagName==='INPUT'?nativeValue(control):diagnosticText(control);
                const label=raw!==null&&raw.length<=512?norm(raw):'';
                submit=!enabled(control)?'disabled':/^sign in$/i.test(label)?'sign-in':/^continue$/i.test(label)?'continue':/^next$/i.test(label)?'next':'other';
                if(!sameOrigin(control.getAttribute('formaction')||form.getAttribute('action'))||!ownTarget(control.getAttribute('formtarget')))return result('ambiguous',submit);
            }
            if(!sameOrigin(form.getAttribute('action'))||!ownTarget(form.getAttribute('target'))||!form.getAttribute('target')&&elements.some(el=>el.matches('base[target]')&&!ownTarget(el.getAttribute('target'))))return result('ambiguous',submit);
            if(!['sign-in','continue','next'].includes(submit))return result('ambiguous',submit);
            const users=inside.filter(el=>el.matches(userSelector)&&visible(el)),enabledUsers=users.filter(el=>enabled(el)&&!el.hasAttribute('readonly'));
            const texts=inside.filter(el=>el.matches('input[type="text"],input[type="email"]')&&visible(el)),passwords=inside.filter(el=>el.matches('input[type="password"]'));
            const visiblePasswords=passwords.filter(visible),enabledPasswords=visiblePasswords.filter(el=>enabled(el)&&!el.hasAttribute('readonly'));
            if(users.length!==texts.length||users.length>1||enabledUsers.length>1||visiblePasswords.length>1||enabledPasswords.length>1)return result('ambiguous',submit);
            const allowed=new Set([...users,...visiblePasswords,...controls]);
            if(inside.some(el=>el.matches('input,select,textarea')&&visible(el)&&el.hasAttribute('required')&&!allowed.has(el)&&!el.matches('input[type="checkbox"]')))return result('ambiguous',submit);
            if(enabledUsers.length===1&&!passwords.length)return result('identifier-only',submit,react);
            if(enabledUsers.length===1&&passwords.length===1&&enabledPasswords.length===1)return result('combined',submit,react);
            if(!enabledUsers.length&&users.length<=1&&passwords.length===1&&enabledPasswords.length===1)return result('password-only',submit,react);
            return result('ambiguous',submit);
        };
        // 9e2e6b27 account-page:312–389; fixed diagnostic only. Its policy
        // deliberately does not inherit N5 submission/enable-wait authority.
        const marriottLoginShape=()=>{
            const u=new URL(request.href);
            if(u.origin!=='https://www.marriott.com'||u.pathname!=='/sign-in.mi'||u.search||u.hash||u.username||u.password)throw 'unauthorized-origin';
            const shape:Record<string,string>={reason:'untrusted',forms:'none','username-text':'none','username-email':'none','username-other':'none',passwords:'none',submits:'none','sign-in-submits':'none','username-disabled':'false','password-disabled':'false','submit-disabled':'false','action-same-origin':'false','target-own':'false'};
            const count=(n:number)=>n===0?'none':n===1?'one':'many',result=(reason:string)=>({...shape,reason});
            const diagnosticText=(root:Element)=>{
                let value='';const visit=(node:Node,depth:number):boolean=>{
                    touch(node);if(depth>64){limit='nodes';throw 'incomplete';}
                    if(node.nodeType===3){const part=node.nodeValue??'';if(value.length+part.length>8192){limit='bytes';throw 'incomplete';}value+=part;return true;}
                    if(node.nodeType!==1)return true;const el=node as Element;
                    if(!visible(el)||el.matches('script,style,template,noscript,input,textarea,select,iframe,svg'))return false;
                    return [...el.childNodes].every(child=>visit(child,depth+1));
                };return visit(root,0)?norm(value):'';
            };
            try{
                const messages=all('h1,h2,[role="alert"]').map(diagnosticText);
                if(messages.some(value=>/^(?:Access Denied|Forbidden|Request (?:was )?(?:blocked|rejected))(?:[.!:]|$)/i.test(value)||/^(?:enter (?:your |the )?(?:verification|security) code|verify your identity|security check|verify (?:that )?you are human)(?:[.!:]|$)/i.test(value)||/(?:incorrect|invalid).*(?:email|member number|password)|(?:email|member number|password).*(?:incorrect|invalid)|we (?:don.t|do not) recognize/i.test(value))||all('input[autocomplete="one-time-code"],iframe[title*="challenge" i],iframe[title*="captcha" i]').length)return result('notice');
                const forms=all('form').filter(form=>all('input[type="password"]').some(el=>form.contains(el)));shape.forms=count(forms.length);
                if(forms.length!==1)return result(forms.length?'forms-many':'forms-none');
                const form=forms[0]!,inputs=all('input').filter(el=>form.contains(el)) as HTMLInputElement[];
                const texts=inputs.filter(el=>el.matches('input[type="text"]')),emails=inputs.filter(el=>el.type==='email'),others=inputs.filter(el=>!el.matches('input[type="text"]')&&!['email','password','hidden','submit','button','checkbox','radio','image','reset','file'].includes(el.type));
                const passwords=inputs.filter(el=>el.matches('input[type="password"]')),submits=all('button[type="submit"],input[type="submit"]').filter(el=>form.contains(el));
                const signin=submits.filter(el=>{const raw=el.tagName==='INPUT'?nativeValue(el):diagnosticText(el);if(raw.length>8192){limit='bytes';throw 'incomplete';}return /^sign in$/i.test(norm(raw));});
                Object.assign(shape,{'username-text':count(texts.length),'username-email':count(emails.length),'username-other':count(others.length),passwords:count(passwords.length),submits:count(submits.length),'sign-in-submits':count(signin.length)});
                const sameOrigin=(raw:string|null)=>{try{return new URL(raw||location.href,document.baseURI).origin==='https://www.marriott.com'}catch{return false}},ownTarget=(raw:string|null)=>!raw||raw==='_self';
                const username=texts.length===1?texts[0]:undefined,password=passwords.length===1?passwords[0]:undefined,button=signin.length===1?signin[0]:undefined;
                shape['username-disabled']=String(!!username&&(username.disabled||username.readOnly||username.matches(':disabled')));shape['password-disabled']=String(!!password&&(password.disabled||password.readOnly||password.matches(':disabled')));shape['submit-disabled']=String(!!button&&button.matches(':disabled'));
                shape['action-same-origin']=String(sameOrigin(form.getAttribute('action'))&&(!button||sameOrigin(button.getAttribute('formaction')||form.getAttribute('action'))));shape['target-own']=String(ownTarget(form.getAttribute('target'))&&(!button||ownTarget(button.getAttribute('formtarget'))));
                if(!username)return result('username-count');if(!password)return result('password-count');if(!button)return result('submit-count');
                if(!username.isConnected||!password.isConnected||!button.isConnected||username.form!==form||password.form!==form||(button as HTMLButtonElement).form!==form)return result('detached');
                if(shape['username-disabled']==='true'||shape['password-disabled']==='true')return result('field-disabled');if(shape['submit-disabled']==='true')return result('submit-disabled');if(shape['action-same-origin']!=='true')return result('action-foreign');if(shape['target-own']!=='true')return result('target-foreign');return result('ready');
            }catch(error){if(['incomplete','timeout','document-changed','unauthorized-origin'].includes(error as string))throw error;return result('read-failed');}
        };
        if (request.operation === 'document.probe') {
            // Reviewed results-page.ts:230–239,552–573 (d30a7c4), r7/r10
            // fixtures: structural hints never inspect native values or text.
            const nativeFacts=p.facts.some((id:string)=>['marriott.destination-hint','marriott.rate-hint','navigation.response-status','marriott.results-state'].includes(id));
            const root=invocationRoot;
            if(nativeFacts&&(request.origin!=='https://www.marriott.com'||location.pathname!=='/search/findHotels.mi'))return fail('unauthorized-origin');
            const ready=()=>['interactive','complete'].includes(document.readyState)&&document.documentElement===root;
            const controls=elements.filter(el=>['INPUT','SELECT','TEXTAREA','BUTTON'].includes(el.tagName));
            const nativePrivate=/[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?(?:in|out)|log[\s_-]?(?:in|out)|register|enroll|member|loyalty|confirmation|payment|receipt|checkout/i;
            const hintSafe=(el:Element)=>safe(el)&&ancestors(el).every(node=>node.tagName!=='FOOTER'&&
                ['id','name','role','aria-label','data-testid','autocomplete',...(node.tagName==='FORM'?['action']:[])].every(attr=>{const value=node.getAttribute(attr);return value===null||value.length<=512&&!nativePrivate.test(value)&&!/recent|history|saved/i.test(value);})&&
                !/\b(?:account|profile|password|credential|login|signin|member|loyalty|payment|recent|history|saved)\b/i.test((node.getAttribute('class')??'').replace(/[_-]/g,' ')));
            const hintDestination=()=>{
                if(controls.length>6000)return false;
                const landmarks=controls.filter(el=>(el.id==='search-destination'||el.getAttribute('name')==='input-text-Destination'));
                if(landmarks.length!==1)return false;
                const el=landmarks[0]!;
                return el.tagName==='INPUT'&&(el.getAttribute('type')??'text').toLowerCase()==='text'&&hintSafe(el)&&
                    (el.id==='search-destination'&&el.getAttribute('name')==='destinationAddress.destination'||el.getAttribute('name')==='input-text-Destination'&&el.getAttribute('role')==='textbox'&&el.getAttribute('autocomplete')==='off'&&/^destination-search-:[A-Za-z0-9]+:-input$/.test(el.id));
            };
            const hintRate=()=>controls.length<=6000&&elements.filter(el=>el.tagName==='A'&&el.hasAttribute('href')).slice(0,6000).some(el=>{
                const raw=el.getAttribute('href')!;if(raw.length>8192)return false;let u:URL;
                try{u=new URL(raw,request.href)}catch{return false}
                return u.origin===request.origin&&!u.username&&!u.password&&u.pathname==='/search/availabilityCalendar.mi'&&hintSafe(el);
            });
            // Reviewed results-page.ts:240–266: exact public refusal markers,
            // reduced to one fixed fact. No raw heading or new text authority.
            const resultsState=()=>{
                for(const el of all('h1,h2,h3,[role="alert"]')){
                    if(!safe(el))continue;
                    let value:string|null=null,named=false;
                    for(const attr of ['aria-label','title']){
                        const raw=el.getAttribute(attr);if(raw===null)continue;
                        if(raw.length<=128&&clean(raw,128)&&!raw.trim())continue;
                        named=true;value=raw.length<=8192&&clean(norm(raw),240)?norm(raw):null;break;
                    }
                    if(!named){const raw=text(el);value=raw!==null&&clean(raw,240)?raw:null;}
                    if(!value)continue;
                    if(/^(?:access denied|forbidden|request (?:was )?(?:blocked|rejected))[.!]?$/i.test(value))return 'denied';
                    if(/^(?:verify (?:that )?you are (?:a )?human|security (?:check|verification)|checking your browser)[.!]?$/i.test(value))return 'challenge';
                    if(/^(?:too many requests|rate limit(?:ed| exceeded)?)[.!]?$/i.test(value))return 'rate-limited';
                }
                return 'none';
            };
            const responseStatus=()=>{
                const q=p.context,u=new URL(request.href);if(!q||q.checkOut<=q.checkIn||!ready())return 'absent';
                const date=(v:string)=>v.slice(5,7)+'/'+v.slice(8,10)+'/'+v.slice(0,4),place=(v:string)=>v.normalize('NFKC').replace(/(?:,|\s)\s*(?:United States|USA|US)\s*$/i,', USA').replace(/[^\p{L}\p{N}]/gu,'').toLowerCase();
                const managed:Record<string,string>={fromDate:date(q.checkIn),fromDateDefaultFormat:date(q.checkIn),'t-start':date(q.checkIn),toDate:date(q.checkOut),toDateDefaultFormat:date(q.checkOut),fromToDate_submit:date(q.checkOut),'t-end':date(q.checkOut),lengthOfStay:String((Date.parse(q.checkOut)-Date.parse(q.checkIn))/86400000),roomCount:'1',numAdultsPerRoom:String(q.adults),childrenCount:'0',useRewardsPoints:'false'};
                if(Object.entries(managed).some(([k,v])=>u.searchParams.getAll(k).length!==1||u.searchParams.get(k)!==v)||u.searchParams.getAll('destinationAddress.destination').length!==1||place(u.searchParams.get('destinationAddress.destination')!)!==place(q.destination))return 'absent';
                try{const v=(performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming|undefined)?.responseStatus;return Number.isInteger(v)&&Number(v)>=100&&Number(v)<=599?Number(v):'absent'}catch{return 'absent'}
            };
            if(nativeFacts&&!ready())return fail('document-changed');
            const values: Record<string, () => unknown> = {'ihg.header':ihgHeader,'document.ready': () => document.readyState, 'document.same': () => 'true',
                'marriott.destination-hint':()=>String(hintDestination()),'marriott.rate-hint':()=>String(hintRate()),'navigation.response-status':responseStatus,'marriott.results-state':resultsState,
                'page.password-visible': () => all('input[type="password"]').length > 0 ? 'true' : 'false',
                'page.refusal': () => all('h1,h2,[role="alert"]').some(n => /^(access denied|forbidden)$/i.test(text(n) ?? '')) ? 'true' : 'false',
                'page.challenge': () => all('input[autocomplete="one-time-code"],iframe[title*="captcha" i]').length > 0 ? 'true' : 'false',
                'app-shell.present': () => elements.some(n => n.matches('script#__NEXT_DATA__,script[src*="/_next/static/"]')) ? 'true' : 'false',
                'reference-page.present': () => document.title === 'Hilton Page Reference Code' ? 'true' : 'false',
                'native-config.kind': () => 'unsupported'};
            let login:ReturnType<typeof hiltonLoginFacts>|undefined;
            for(const [id,field]of [['login.shape','shape'],['login.submit','submit'],['login.settled','settled']]as const)values[id]=()=>{login??=hiltonLoginFacts();return field==='settled'?String(login.settled):login[field];};
            let marriottShape:Record<string,string>|undefined;
            for(const id of p.facts)if(id.startsWith('marriott.login-shape.'))values[id]=()=>{marriottShape??=marriottLoginShape();return marriottShape[id.slice('marriott.login-shape.'.length)];};
            const facts=p.facts.map((id: string) => ({id, value: values[id]!()}));check();if(nativeFacts&&!ready())return fail('document-changed');
            return {ok: true, result: {document: request.document, facts, visitedNodes: visited, complete: true, limit: null}, handles: []};
        }
        const unique = (nodes: Element[], el?: Element) => nodes.length === 1 && (!el || nodes[0] === el);
        const publicInput = (el: Element) => el.tagName === 'INPUT' && (el.getAttribute('type') ?? 'text').toLowerCase() === 'text' && safe(el);
        const destinations = all('input').filter(n => publicInput(n) && (n.getAttribute('name') === 'input-text-Destination' || /^(?:Destination|Destination:|Where to\?)$/i.test(label(n) ?? '') && /destination/i.test(metadata(n))) && enabled(n) && !n.hasAttribute('readonly'));
        const destination = destinations.length === 1 ? destinations[0]! : null;
        // Native results-page.ts:99–104,269–304 at 8a662f7: correlation
        // classifies the exact untouched echo before touching its native value.
        // Ruling 1's flexible destination action input remains independent.
        const resultsEcho=()=>{
            if(new URL(request.href).pathname!=='/search/findHotels.mi')return destination;
            const landmarks=elements.filter(el=>el.id==='search-destination'||el.getAttribute('name')==='input-text-Destination');
            // Retain the already-registered bounded search-form echo class.
            if(!landmarks.length)return destination&&associatedForm(destination)?destination:null;
            if(landmarks.length!==1)return null;
            const el=landmarks[0]!;
            if(!visible(el)||!publicInput(el)||!(el.id==='search-destination'&&el.getAttribute('name')==='destinationAddress.destination'||el.getAttribute('name')==='input-text-Destination'&&el.getAttribute('role')==='textbox'&&el.getAttribute('autocomplete')==='off'&&/^destination-search-:[A-Za-z0-9]+:-input$/.test(el.id)))return null;
            let name:string|null=null;
            for(const attr of ['aria-label','placeholder','title']){const raw=el.getAttribute(attr);if(raw!==null&&raw.trim()!==''){name=clean(raw,160)?raw.trim():null;return name==='Destination'?el:null;}}
            const labels=[...((el as HTMLInputElement).labels??[])];
            if(labels.length<1||labels.length>4)return null;
            const names=labels.map(n=>text(n)).filter(v=>v!==null);
            return names.length===1&&names[0]==='Destination'?el:null;
        };
        const destinationEcho=resultsEcho();
        // destination-page.ts r9 native button recipe: only this exact action
        // admits bounded blank metadata fallback and implicit type outside forms.
        const findHotelsLabel=(el:Element)=>{
            if(el.tagName!=='BUTTON'||!safe(el))return null;
            for(const attr of ['aria-label','placeholder','title']){
                const raw=el.getAttribute(attr);if(raw===null)continue;
                if(!raw.trim()){if(!clean(raw,128))return null;continue;}
                return clean(raw,160)?norm(raw):null;
            }
            const value=text(el);return value!==null&&clean(value,160)?norm(value):null;
        };

        const controlId = (el: Element): 'marriott.destination' | 'marriott.dates' | 'marriott.guests' | null => {
            if (request.origin !== 'https://www.marriott.com' || !safe(el)) return null;
            if (el === destinationEcho) return 'marriott.destination';
            // Classify the exact control shape before any native value read.
            // A generic public-looking input is not an echo source.
            const inputShape = publicInput(el) && el.hasAttribute('readonly') && el.getAttribute('role') === 'textbox';
            const guestShape = el.tagName === 'BUTTON' && (/(?:rooms_and_guests_section|room-guest-header)/.test(metadata(el)) || el.id === 'guests');
            if (!inputShape && el.tagName !== 'BUTTON' && !guestShape) return null;
            const name = label(el) ?? (el.getAttribute('name') === 'input-text-Dates' ? 'Dates' : el.getAttribute('name') === 'input-text-Rooms & Guests' ? 'Rooms & Guests' : null);
            const dateShape = inputShape && name === 'Dates' || el.tagName === 'BUTTON' && /^(?:Stay Dates|Check-in|Check-out|CHECK IN|CHECK OUT)(?=$|[A-Z\s,(])/.test(name ?? '');
            const guestsShape = inputShape && name === 'Rooms & Guests' || guestShape;
            if (!dateShape && !guestsShape) return null;
            const value = el.tagName === 'INPUT' ? nativeValue(el) : text(el);
            if (value === null || !clean(value, 160)) return null;
            if (dateShape) return 'marriott.dates';
            if (guestsShape && /\d+\s+(?:Room|Guest|Adult)/i.test(value)) return 'marriott.guests';
            return null;
        };
        const echoId = (el: Element) => {
            const id = controlId(el);
            return id && !state.written.has(el) && !state.echoWrites.has(id) ? id : null;
        };
        const dates = elements.filter(n => controlId(n) === 'marriott.dates'), guests = elements.filter(n => controlId(n) === 'marriott.guests');
        const contains = (root: Element, el: Element) => root === el || root.contains(el);
        const noSensitive = (root: Element) => elements.filter(n => contains(root, n)).every(n => !sensitive(n) && !privateRegion(n));
        const headers = all('header,[role="banner"],.search-header,[data-testid="search-header"]').filter(n => dates.some(d => contains(n, d)) && guests.some(g => contains(n, g)) && noSensitive(n));
        const searchForm = destination && associatedForm(destination);
        const nativeRoot = destination?.getAttribute('name') === 'input-text-Destination' ? ancestors(destination).slice(1, 17).find(n => noSensitive(n) && elements.filter(el => contains(n,el) && el.matches('button') && findHotelsLabel(el) === 'Find Hotels').length === 1) ?? destination.parentElement : null;
        const searchRoot = searchForm && formSafe(destination!) && noSensitive(searchForm) ? searchForm : headers.length === 1 ? headers[0]! : nativeRoot && noSensitive(nativeRoot) ? nativeRoot : null;
        const url = new URL(request.href);
        // Date spellings from the native query/header fixtures. Compare the
        // concrete pinned dates, never accept a generic date-looking label.
        const dateParts = (value: string | null) => {
            if (!value) return null;
            const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value), us = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
            const parts = iso ? [+iso[1]!, +iso[2]!, +iso[3]!] : us ? [+us[3]!, +us[1]!, +us[2]!] : null;
            if (!parts) return null;
            const date = new Date(Date.UTC(parts[0]!, parts[1]! - 1, parts[2]!));
            return date.getUTCFullYear() === parts[0] && date.getUTCMonth() + 1 === parts[1] && date.getUTCDate() === parts[2] ? date : null;
        };
        const echoValue = (el: Element) => el.tagName === 'INPUT' ? nativeValue(el) : text(el) ?? '';
        const place=(v:string)=>v.normalize('NFKC').replace(/(?:,|\s)\s*(?:United States|USA|US)\s*$/i,', USA').replace(/[^\p{L}\p{N}]/gu,'').toLowerCase();
        let queryAgreement: boolean | undefined;
        const queryAgrees = () => queryAgreement ??= (() => {
            const query = url.searchParams;
            const guard = p.context?.kind === 'marriott-stay' ? p.context : null;
            const from = query.get('fromDate') ?? query.get('fromDateDefaultFormat') ?? guard?.checkIn, to = query.get('toDate') ?? query.get('toDateDefaultFormat') ?? guard?.checkOut;
            const adults = query.get('numAdultsPerRoom') ?? (guard ? String(guard.adults) : null), rooms = query.get('roomCount') ?? (guard ? '1' : null);
            if (guard && (dateParts(from)?.getTime() !== dateParts(guard.checkIn)?.getTime() || dateParts(to)?.getTime() !== dateParts(guard.checkOut)?.getTime() || adults !== String(guard.adults) || rooms !== '1')) return false;
            const arrival = dateParts(from), departure = dateParts(to);
            if (!arrival || !departure || departure <= arrival || !/^[1-3]$/.test(adults ?? '') || rooms !== '1') return false;
            const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
            const display = (date: Date) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getUTCDay()] + ', ' + months[date.getUTCMonth()] + ' ' + date.getUTCDate();
            const untouched = dates.filter(n => echoId(n) === 'marriott.dates');
            const ins = untouched.filter(n => /^(?:CHECK IN|Check-in)/.test(echoValue(n))), outs = untouched.filter(n => /^(?:CHECK OUT|Check-out)/.test(echoValue(n)));
            const separate = ins.length === 1 && outs.length === 1 && echoValue(ins[0]!).replace(/^(?:CHECK IN|Check-in)\s*/, '') === display(arrival) && echoValue(outs[0]!).replace(/^(?:CHECK OUT|Check-out)\s*/, '') === display(departure);
            const range = months[arrival.getUTCMonth()] + ' ' + arrival.getUTCDate() + ' - ' + (arrival.getUTCMonth() === departure.getUTCMonth() ? '' : months[departure.getUTCMonth()] + ' ') + departure.getUTCDate();
            // Echoes remain independent: connector writes cannot corroborate the
            // query, including replacement controls after a suggestion click.
            return (separate || untouched.some(n => {
                const v = echoValue(n);
                const unpadded = (text:string) => text.replace(/(, [A-Z][a-z]{2} )0([1-9])(?=\D|$)/g,'$1$2');
                return unpadded(v) === 'Stay Dates (' + (departure.getTime()-arrival.getTime())/86400000 + ' NIGHTS)' + display(arrival) + display(departure) || v === from + ' to ' + to || n.tagName === 'INPUT' && arrival.getUTCFullYear() === departure.getUTCFullYear() && v === range;
            })) && guests.some(n => echoId(n) === 'marriott.guests' && /^1\s+Room,\s+[1-3]\s+(?:Adults?|Guests?)$/i.test(echoValue(n)) && new RegExp('(?:^|\\D)' + adults + '\\s+(?:adult|guest)', 'i').test(echoValue(n))) &&
                (!query.has('destinationAddress.destination') || !!destinationEcho && !state.written.has(destinationEcho) && !state.echoWrites.has('marriott.destination') && (()=>{const raw=nativeValue(destinationEcho),expected=query.get('destinationAddress.destination')!;return clean(raw,160)&&clean(expected,160)&&place(raw)===place(expected)})());
        })();
        const sensitiveCatalogControl=(el:Element)=>{
            if(!['INPUT','SELECT','TEXTAREA','BUTTON'].includes(el.tagName))return false;
            const autocomplete=el.getAttribute('autocomplete')??'';
            return ['password','email'].includes((el.getAttribute('type')??'').toLowerCase())||autocomplete.length>256||autocomplete.split(/\s+/).some(token=>/^(?:cc-.*|current-password|new-password|one-time-code|username|email)$/i.test(token));
        };
        const cards = all('.property-card').filter(card=>safe(card)&&!elements.some(el=>contains(card,el)&&sensitiveCatalogControl(el)));
        // Reviewed results-page.ts public names/rate labels. This is not a
        // generic accessible-name projection: only these two catalog leaves,
        // inside an already guarded property card, may use the fixed attributes.
        const catalogText=(el:Element):string|null=>{
            const name=el.tagName==='BUTTON'&&!el.hasAttribute('type');
            const rate=el.tagName==='A'&&(()=>{try{const u=new URL(el.getAttribute('href')??'',document.baseURI);return u.origin===request.origin&&u.pathname==='/search/availabilityCalendar.mi'&&!u.username&&!u.password&&!u.hash}catch{return false}})();
            if(authority!=='marriott.catalog'||!cards.some(card=>contains(card,el))||!name&&!rate)return text(el);
            if(!safe(el))return null;
            for(const attr of ['aria-label','title']){
                const raw=el.getAttribute(attr);if(raw===null)continue;
                if(raw.length>8192){limit='bytes';return null;}
                if(raw.length<=128&&/^\s*$/.test(raw)&&clean(raw))continue;
                const value=norm(raw);return clean(value,name?256:160)?value:null;
            }
            const value=text(el);return value!==null&&value.length<=(name?256:160)?value:null;
        };
        const registeredSummaries = all('.results-summary,[data-testid="results-summary"],.results-count,.distance-sort').filter(n => text(n) !== null);
        // Native results use unclassed spans/divs, including nested copies of
        // the same range (Marriott e50a232). Never authorize their broad parent.
        const conflictingRange = all('span,div,p').some(n => !cards.some(card => contains(card, n)) && /^\d+\s*[-–]\s*\d+\s+of\s+\d+\s+Results$/i.test(text(n) ?? '') && n.hasAttribute('aria-label') && norm(n.getAttribute('aria-label')!) !== text(n));
        const ranges = all('span,div,p').filter(n => !cards.some(card => contains(card, n)) && /^\d+\s*[-–]\s*\d+\s+of\s+\d+\s+Results$/i.test(text(n) ?? '') && (!n.hasAttribute('aria-label') || norm(n.getAttribute('aria-label')!) === text(n)));
        const rangeRoots = ranges.filter(n => !ranges.some(other => other !== n && contains(other, n) && text(other) === text(n)));
        const sorts = all('button[aria-label="Sort by options: Distance dropdown"]').filter(n => safe(n) && n.getAttribute('type') === 'button' && text(n) === 'Distance');
        const summaries = [...registeredSummaries, ...(!conflictingRange && rangeRoots.length === 1 && sorts.length === 1 ? ranges.concat(sorts) : [])];
        const resultsRegion = url.pathname === '/search/findHotels.mi' && cards.length > 0 && (registeredSummaries.some(n => /(?:\d+\s+(?:hotels|properties|results)|distance)/i.test(text(n) ?? '')) || !conflictingRange && rangeRoots.length === 1 && sorts.length === 1);
        const headings = all('h1,h2,h3,h4,h5,h6,[role="heading"]').filter(n => safe(n) && text(n) !== null);
        const hotelHeadings = headings.filter(n => p.context?.kind === 'marriott-stay' ? text(n) === p.context.hotel : /hotel/i.test(metadata(n)) && (n.getAttribute('data-marsha') ?? n.getAttribute('data-property-code')) === url.searchParams.get('propertyCode'));
        const roomRegion = url.pathname === '/reservation/rateListMenu.mi' && hotelHeadings.length === 1 && queryAgrees();
        const rateButtons = all('button[data-testid="rate-button"]').filter(n => safe(n) && /^(View Rates|Hide Rates)$/.test(label(n) ?? ''));
        const roomCard = (el: Element) => ancestors(el).slice(0, 16).find(n => /(?:room-card|room-details|room-type)/.test(metadata(n)) && (rateButtons.filter(b => contains(n, b)).length === 1 || !effect && rateButtons.filter(b => contains(n,b)).length === 0 && [...state.nodes.values()].some(ref=>ref.node===n && ref.authority==='marriott.room-rates' && ref.room?.armed && ref.room.name===roomName(n) && Date.now()-ref.room.capturedAt<=8000 && JSON.stringify(ref.context)===JSON.stringify(p.context))) && !hotelHeadings.some(h => contains(n, h)) && noSensitive(n)) ?? null;
        const points = all('input[type="checkbox"][name="useRewardsPoints"]').filter(safe);
        const updates = all('button').filter(n => safe(n) && (n.getAttribute('data-testid') === 'shop-FindBtn' && label(n) === 'Update Search' || !n.hasAttribute('data-testid') && text(n) === 'Update'));
        const tax = all('input[type="checkbox"][id="Showwithtaxesandfees"]').filter(safe);
        const pagination = all('.shop-pagination').filter(safe);
        const activePages = all('.shop-pagination-item.active.t-label-s').filter(n => pagination.some(root => contains(root, n)));
        const nextPages = all('[aria-label="NextPage"]').filter(n => pagination.some(root => contains(root, n)) && enabled(n));
        const findButtons = all('button').filter(n => findHotelsLabel(n) === 'Find Hotels');
        const declarations = destination ? [destination.getAttribute('aria-controls'),destination.getAttribute('aria-owns')].filter((v):v is string=>v!==null) : [];
        const declaredIds = declarations.flatMap(v=>v.trim().split(/\s+/));
        const invalidCatalog = declarations.some(v=>v.length>1031 || new Set(v.trim().split(/\s+/)).size!==v.trim().split(/\s+/).length) || declaredIds.length > 8 || declaredIds.some(v=>!v || !/^[A-Za-z][A-Za-z0-9_.:-]{0,127}$/.test(v)) || declaredIds.some(id=>elements.filter(n=>n.id===id).length>1 || elements.some(n=>n.id===id && (n.getAttribute('role')!=='listbox' || ancestors(n).some(a=>sensitive(a)||privateRegion(a)) || !formSafe(n))));
        const listboxes = invalidCatalog ? [] : all('[role="listbox"]').filter(n=>declarations.length ? declaredIds.includes(n.id) : !!searchRoot && contains(searchRoot,n));
        const searchTarget = (el: Element) => {
            const form = associatedForm(el);
            if (!form) return !!nativeRoot && contains(nativeRoot,el) && el.tagName === 'BUTTON' && (el.getAttribute('type')===null||el.getAttribute('type')==='button') && !el.hasAttribute('formaction') && !el.hasAttribute('formtarget');
            if (el.getAttribute('formtarget') && el.getAttribute('formtarget') !== '_self' || form.target && form.target !== '_self') return false;
            const target = new URL(el.getAttribute('formaction') ?? form.getAttribute('action') ?? request.href, document.baseURI);
            return target.origin === request.origin && target.pathname === '/search/findHotels.mi' && !target.username && !target.password && !target.hash;
        };
        const paginationTarget = (el: Element): boolean => {
            if (el.tagName === 'BUTTON') return el.getAttribute('type') === 'button' && !el.hasAttribute('formaction');
            if (el.tagName !== 'A' || el.getAttribute('target') && el.getAttribute('target') !== '_self') return false;
            try {
                const target = new URL(el.getAttribute('href') ?? '', document.baseURI), current = new URL(request.href);
                if (target.origin !== current.origin || target.pathname !== '/search/findHotels.mi' || target.username || target.password || target.hash || target.searchParams.getAll('page').length !== 1 || Number(target.searchParams.get('page')) !== Number(current.searchParams.get('page') ?? '1') + 1) return false;
                target.searchParams.delete('page'); current.searchParams.delete('page'); target.searchParams.sort(); current.searchParams.sort(); return target.search === current.search;
            } catch { return false; }
        };
        const noBooking = (el: Element) => !/\b(select|reserve|book|purchase|pay)\b/i.test(label(el) ?? '') && el.tagName === 'BUTTON' && el.getAttribute('type') === 'button' && !el.hasAttribute('formaction');
        const rateLabel = (el:Element): string | null => {
            if (!safe(el)) return null;
            for (const attr of ['aria-label','title']) { const value = el.getAttribute(attr); if (value?.trim()) return value.length <= 256 && clean(value,256) ? norm(value) : null; }
            const value = text(el); return value && value.length <= 256 ? value : null;
        };
        const selectedLinks = () => {
            if (p.context?.kind !== 'marriott-rate' || url.pathname !== '/search/findHotels.mi') return [];
            const names = all('button:not([type])').filter(n => rateLabel(n) !== null);
            if (names.filter(n => rateLabel(n) === p.context.hotel).length !== 1) return [];
            const nightly = (name:string) => { const m=/^((?:[1-9]\d{0,5}|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d{2})?)\s*USD\s*\/\s*Night$/i.exec(name); return m ? Number(m[1]!.replace(/,/g,'')) : null; };
            const links = all('a').flatMap(el => {
                const label = rateLabel(el);
                if (!label || label.toLowerCase() !== 'view rates' && nightly(label) !== p.context.amount || el.getAttribute('target') && el.getAttribute('target') !== '_self' || associatedForm(el)) return [];
                try { const u = new URL(el.getAttribute('href') ?? '', document.baseURI);
                    if (u.origin !== request.origin || u.pathname !== '/search/availabilityCalendar.mi' || u.username || u.password || u.hash || u.href.length > 8192) return [];
                    return [{el,href:u.href,kind:label.toLowerCase()==='view rates'?'view':'price'}];
                } catch { return []; }
            });
            if (links.length > 256) return [];
            const paired = links.filter(link => {
                for (const container of ancestors(link.el).slice(1,13)) {
                    if (!container.matches('div,section,article,li') || !safe(container) || elements.some(n=>contains(container,n)&&sensitive(n))) break;
                    const inside = names.filter(n=>contains(container,n));
                    if (inside.length > 1) break;
                    if (inside.length === 1) return rateLabel(inside[0]!) === p.context.hotel;
                }
                return false;
            });
            const views = paired.filter(l=>l.kind==='view'), group = views.length ? views : paired.filter(l=>l.kind==='price');
            return new Set(group.map(l=>l.href)).size === 1 ? group.map(l=>l.el) : [];
        };
        const rateLinks = selectedLinks();
        const predicates = (el: Element): Record<string, () => boolean> => {
            const card = roomCard(el), header = headers.find(n => contains(n, el)), form = associatedForm(el);
            const exact = (v: string) => label(el) === v;
            return {
                'bounded-public-property-rate-pair': () => (rateLinks.includes(el)), 'guarded-property-and-nightly-rate': () => (rateLinks.includes(el)),
                'top-frame': () => (window === window.top), 'owned-current-document': () => (state.document === document && state.href === location.href), 'visible-connected': () => (visible(el)),
                'visible-native-header': () => (ancestors(el).some(n => n.matches('header,[role="banner"]') && visible(n))), 'hooked-signin-anchor': () => (el.matches('a.login-signin')&&!el.hasAttribute('disabled')&&el.getAttribute('aria-disabled')!=='true'),
                'exact-signin-or-account-home-fallback': () => ihgSigninKind(el)!=='none',
                'outside-form': () => (!form && !el.hasAttribute('form')), 'self-target': () => (el.tagName === 'A' && (!el.getAttribute('target') || el.getAttribute('target') === '_self') && (() => { const u = new URL(el.getAttribute('href') ?? '', document.baseURI); return u.origin === request.origin && !u.username && !u.password && /^(?:\/hotels\/us\/en\/(?:reservation|login)|\/rewardsclub\/us\/en\/login)(?:[/?#]|$)/.test(u.pathname); })()),
                'public-hotel-search-region': () => (!!searchRoot && (contains(searchRoot, el) || listboxes.some(n => contains(n, el))) || authority === 'marriott.query-echo' && url.pathname === '/search/findHotels.mi' && !!destination && dates.length > 0 && guests.length === 1 && controlId(el) !== null),
                'unique-labelled-destination-textbox': () => (unique(destinations, el)), 'safe-associated-form': () => (formSafe(el)), 'no-sensitive-sibling-control': () => (!!searchRoot && noSensitive(searchRoot)),
                'listbox-associated-with-destination': () => (unique(listboxes) && contains(listboxes[0]!, el)), 'public-place-option': () => (el.getAttribute('role') === 'option' && enabled(el) && text(el) !== null),
                'no-history-option': () => (!ancestors(el).some(n => /recent|saved|history/i.test(metadata(n)))),
                'unique-find-hotels-button': () => (unique(findButtons, el)), 'validated-search-only-controls': () => (!!searchForm && form === searchForm && dates.some(n => contains(searchForm, n)) && guests.some(n => contains(searchForm, n)) && noSensitive(searchForm) || !form && !!nativeRoot && contains(nativeRoot,el) && noSensitive(nativeRoot)), 'same-origin-search-target': () => (searchTarget(el)),
                'public-hotel-results-region': () => (resultsRegion), 'property-card-or-results-summary': () => (cards.some(n => contains(n, el)) || summaries.some(n => contains(n, el))), 'correlated-public-query': () => (queryAgrees()),
                'unique-native-pagination': () => (unique(pagination)), 'active-page-matches': () => (unique(activePages) && /^\d+$/.test(text(activePages[0]!) ?? '') && Number(text(activePages[0]!) ?? '') === Number(url.searchParams.get('page') ?? '1')),
                'unique-next-page-control': () => (unique(nextPages) && (el === nextPages[0] || !effect && pagination.some(n => contains(n, el))) && (nextPages[0]?.tagName !== 'BUTTON' || nextPages[0]?.getAttribute('type') === 'button') && !associatedForm(nextPages[0] ?? el) && !!nextPages[0] && paginationTarget(nextPages[0])),
                'registered-echo-control': () => (echoId(el) !== null), 'untouched-in-document': () => (!state.written.has(el)),
                'public-room-rates-region': () => (roomRegion), 'unique-matching-hotel-heading': () => (unique(hotelHeadings)), 'bounded-room-card': () => (!!card),
                'unique-rate-button': () => (!!card && el.tagName === 'BUTTON' && el.getAttribute('type') === 'button' && el.getAttribute('data-testid') === 'rate-button' && exact('View Rates') && enabled(el)),
                'expands-rates-only': () => (!!card && (el.getAttribute('aria-expanded') === null || el.getAttribute('aria-expanded') === 'false')), 'no-booking-target': () => (noBooking(el)),
                'unique-show-taxes-checkbox': () => (unique(tax, el) && (!effect || !nativeChecked(el))), 'exact-show-with-taxes-and-fees-label': () => (exact('Show with taxes and fees')),
                'unique-header-edit-button': () => (!!header && el.tagName === 'BUTTON' && el.getAttribute('type') === 'button' && !el.hasAttribute('formaction') && exact('Edit') && enabled(el) && unique(all('button').filter(n => contains(header, n) && label(n) === 'Edit'))),
                'outside-room-cards': () => (!card), 'unique-useRewardsPoints-checkbox': () => (unique(points, el) && (!effect || !nativeChecked(el)) && enabled(el)),
                'unique-update-search-or-update-button': () => (unique(updates, el)), 'type-button': () => (el.tagName === 'BUTTON' && el.getAttribute('type') === 'button'),
                'bounded-common-ancestor-of-points-and-guests': () => (unique(points) && ancestors(el).slice(0, 16).some(n => contains(n, points[0]!) && guests.some(g => contains(n, g)) && !rateButtons.some(b => contains(n, b)) && !hotelHeadings.some(h => contains(n, h)) && noSensitive(n))),
            };
        };
        if (request.operation === 'destination.observe') {
            const own = state.ownDestination;
            if (!own?.clicked || !own.selected || !destination || !safe(destination) || !formSafe(destination)) return fail('guard-failed');
            const value = nativeValue(destination); // Reobserve after the click; never return this value.
            if (value.length > 160) return fail('incomplete');
            const normalized = (v:string) => v.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu,'').toLowerCase();
            const catalog = invalidCatalog || listboxes.length > 1 ? 'ambiguous' : listboxes.length === 1 ? 'visible' : 'dismissed';
            return {ok:true,handles:[],result:{document:request.document,rawChanged:value !== own.before,normalizedEqual:normalized(value) === normalized(own.selected),nodeReplaced:destination !== own.node,catalog}};
        }
        if (!rule || !authority) return fail('unauthorized-action');
        const baseSafe = new URL(document.baseURI).origin === request.origin && elements.filter(el => el.tagName === 'BASE').every(el => !el.getAttribute('target') || el.getAttribute('target') === '_self');
        const allowed = (el: Element, intent: string) => {
            if (!baseSafe) return false;
            if (![...rule.reads, ...rule.actions].includes(intent as never) || !safe(el)) return false;
            const facts = predicates(el);
            return rule.predicates.length > 0 && rule.predicates.every(id => facts[id]?.() === true);
        };
        // The CSS subset sees a sanitized tree, and only AFTER authority has been
        // established. Raw value/data/script attributes cannot act as an oracle.
        const inertDocument = document.implementation.createHTMLDocument('');
        const selectorMatch = (el: Element, selector: string): boolean => {
            const chain = ancestors(el).reverse(), clones: Element[] = [];
            for (const source of chain) {
                const clone = inertDocument.createElement(source.tagName.toLowerCase());
                for (const name of ['id', 'class', 'name', 'type', ...rule.attributes]) {
                    const value = source.getAttribute(name);
                    if (name !== 'href' && value !== null && clean(value, 8192) && (name !== 'href' || (() => { try { return new URL(value, document.baseURI).origin === request.origin; } catch { return false; } })())) clone.setAttribute(name, value);
                }
                if (clones.length) clones[clones.length - 1]!.appendChild(clone);
                clones.push(clone);
            }
            try { return clones[clones.length - 1]!.matches(selector); } catch { throw 'invalid-input'; }
        };
        const resolveNode = (handle: Handle): Element => {
            const ref = state.nodes.get(handle.id);
            if (!ref) throw 'stale-handle';
            if (!ref.node.isConnected || ref.node.ownerDocument !== document) {
                if (request.operation !== 'document.extract' || authority !== 'marriott.room-rates' || !request.allowRoomReacquisition || !ref.room?.armed || Date.now() - ref.room.capturedAt > 8000) throw 'node-replaced';
                if ((tax.length === 1 ? nativeChecked(tax[0]!) : null) !== ref.room.taxes || (points.length === 1 ? nativeChecked(points[0]!) : null) !== ref.room.points) throw 'node-replaced';
                const replacements = elements.filter(n => roomCard(n) === n && allowed(n, 'text') && roomName(n) === ref.room!.name && rateButtons.filter(b => !contains(n, b)).length >= ref.room!.outside);
                if (replacements.length !== 1 || [...state.nodes.values()].some(r => r !== ref && r.node !== replacements[0] && r.room?.name === ref.room!.name)) throw 'node-replaced';
                return replacements[0]!;
            }
            if (JSON.stringify(ref.context) !== JSON.stringify(p.context)) throw 'guard-failed';
            if (ref.authority !== authority) throw 'unauthorized-action';
            return ref.node;
        };
        const roomName = (el: Element): string | null => { const names = headings.filter(n => contains(el, n) && !hotelHeadings.includes(n)); return names.length === 1 ? text(names[0]!) : null; };
        const handles: (Handle & {kind: 'node'})[] = [];
        const handleFor = (el: Element) => {
            for (const [id, ref] of state.nodes) if (ref.node === el && ref.authority === authority && JSON.stringify(ref.context) === JSON.stringify(p.context)) return {kind: 'node' as const, id};
            if (state.nodes.size >= 2048) throw 'buffer-exhausted';
            const detached = [...state.nodes.values()].filter(ref => ref.authority === authority && !ref.node.isConnected);
            if (detached.length && authority !== 'marriott.destination' && !(authority === 'marriott.room-rates' && request.allowRoomReacquisition && detached.some(ref => ref.room?.armed && ref.room.name === roomName(el) && Date.now() - ref.room.capturedAt <= 8000))) throw 'node-replaced';
            if (authority === 'marriott.destination' && state.destination && state.destination !== el) {
                if (state.destination.isConnected || state.written.has(state.destination) || state.destinationReacquisitions >= 1) throw 'node-replaced';
                state.destinationReacquisitions++;
            }
            if (authority === 'marriott.destination') state.destination = el;
            const handle = {kind: 'node' as const, id: [...crypto.getRandomValues(new Uint8Array(16))].map(n => n.toString(16).padStart(2, '0')).join('')};
            const name = authority === 'marriott.room-rates' ? roomName(el) : null;
            state.nodes.set(handle.id, {node: el, authority, context:p.context, ...(name ? {room: {name, outside: rateButtons.filter(b => !contains(el, b)).length, capturedAt: Date.now(), armed: false, taxes: tax.length === 1 ? nativeChecked(tax[0]!) : null, points: points.length === 1 ? nativeChecked(points[0]!) : null}} : {})}); handles.push(handle); return handle;
        };
        if (request.operation === 'url.link' || request.operation === 'url.navigate') {
            const node = resolveNode(p.node);
            if (!allowed(node, 'node') || node.tagName !== 'A') return fail('unauthorized-action');
            const href = new URL(node.getAttribute('href') ?? '', document.baseURI).href;
            if (href.length > 8192 || new TextEncoder().encode(JSON.stringify(href)).length > 32768) return fail('oversized');
            if (request.operation === 'url.navigate') {
                if (href !== p.href) return fail('guard-failed');
                return navigate();
            }
            return {ok:true,handles:[],result:{href}}; // Private worker handoff only.
        }
        const root = p.root ? resolveNode(p.root) : null;
        const fields: string[] = request.operation === 'document.snapshot' ? ['text', ...(rule.reads.includes('node') ? ['node'] : [])] : p.fields ?? ['node'];
        const candidates = elements.filter(el => (!root || contains(root, el)) && fields.every(f => allowed(el, f)));
        const selected = p.selectors ? candidates.filter(el => p.selectors.some((selector: string) => selectorMatch(el, selector))) : [];
        if(authority==='ihg.sign-in-entry')selected.sort((a,b)=>Number(ihgSigninKind(a)==='fallback')-Number(ihgSigninKind(b)==='fallback'));
        if (effect) {
            const node = resolveNode(p.node), intent = request.operation === 'public.fill' ? 'fill' : request.operation === 'document.scroll' ? 'scroll' : 'click';
            if (!allowed(node, intent) || !enabled(node)) return fail('unauthorized-action');
            if (authority === 'marriott.suggestions' && elements.filter(el=>el.getAttribute('role')==='option' && listboxes.some(box=>contains(box,el)) && safe(el) && text(el)===text(node)).length !== 1) return fail('guard-failed');
            if (authority === 'marriott.suggestions' && !p.guards.some((g: any) => g.kind === 'text-equals' && g.value === text(node))) return fail('guard-failed');
            for (const guard of p.guards) {
                if (guard.kind === 'text-equals' && text(node) !== guard.value) return fail('guard-failed');
                if (guard.kind === 'attribute-equals' && (!rule.attributes.includes(guard.name) || (guard.name === 'checked' ? String(nativeChecked(node)) : node.getAttribute(guard.name)) !== guard.value)) return fail('guard-failed');
                if (guard.kind === 'count-equals' && candidates.filter(el => selectorMatch(el, guard.selector)).length !== guard.value) return fail('guard-failed');
            }
            if (request.operation === 'public.fill' && (node.tagName !== 'INPUT' || rule.fill !== 'native-setter-input-focus-once' || !clean(p.value, 160))) return fail('unauthorized-action');
            if (state.actions.size >= 2048) return fail('buffer-exhausted');
            let before: Results<'document.extract'> | undefined;
            if (p.observe) {
                const read = hotelDocumentPrimitive({...request, operation: 'document.extract', authority: p.observe.authority, rule: request.observeRule, params: {...p.observe, context:p.context, fields: ['text', 'node']}, maxNodes: p.observe.maxNodes ?? 12000, maxRows: p.observe.maxRows ?? 1000, maxBytes: p.observe.maxBytes ?? 524288});
                if (!read.ok) return read;
                if (!read.result.complete) return fail('incomplete');
                before = read.result; handles.push(...read.handles);
                const observedRoot = state.nodes.get(p.observe.root.id);
                if (observedRoot?.room && p.observe.authority === 'marriott.room-rates') { observedRoot.room.armed = true; observedRoot.room.capturedAt = Date.now(); observedRoot.room.taxes = authority === 'marriott.taxes' ? true : tax.length === 1 ? nativeChecked(tax[0]!) : null; observedRoot.room.points = authority === 'marriott.points-toggle' ? true : points.length === 1 ? nativeChecked(points[0]!) : null; }
            }
            check();
            // Claim before any focus/setter/click/scroll event can execute page JS.
            state.actions.set(p.actionId, {fingerprint});
            try {
                if (intent === 'fill') {
                    if (!afterFocus) {
                        HTMLElement.prototype.focus.call(node);
                        // Focus executes page listeners. Rebuild every predicate and
                        // guard, including forms/labels, in this same injection.
                        const continued = hotelDocumentPrimitive(request, true);
                        return continued.ok ? continued : fail('effect-unknown');
                    }
                    state.written.add(node); state.echoWrites.add('marriott.destination'); state.ownDestination = {node,value:p.value};
                    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, p.value);
                    node.dispatchEvent(new Event('input', {bubbles: true}));
                } else if (intent === 'scroll') {
                    const rect = node.getBoundingClientRect();
                    // One viewport maximum per action; no caller distance or loop.
                    const amount = Math.max(-innerHeight, Math.min(innerHeight, rect.top - (p.block === 'center' ? innerHeight / 2 : p.block === 'end' ? innerHeight : 0)));
                    window.scrollBy({top: amount, behavior: 'instant'});
                } else {
                    // A suggestion writes the destination even if its handler
                    // replaces that control. Search and points clicks do not
                    // write the independent stay/guest query echoes.
                    if (authority === 'marriott.suggestions') {
                        if (!destination || state.ownDestination?.node !== destination) throw 'guard-failed';
                        state.ownDestination.selected = text(node)!; state.ownDestination.before = state.ownDestination.value; state.ownDestination.clicked = true;
                        state.written.add(destination); state.echoWrites.add('marriott.destination');
                    }
                    HTMLElement.prototype.click.call(node);
                }
                const result = {actionId: p.actionId, effect: 'performed', document: request.document, ...(before ? {observation: {before, after: before}} : {})};
                state.actions.set(p.actionId, {fingerprint, result: {actionId: p.actionId, effect: 'performed', document: request.document}}); return {ok: true, result, handles};
            } catch { return fail('effect-unknown'); }
        }
        if (request.operation === 'document.wait') {
            const matched = p.state === 'absent' ? selected.length === 0 : p.state === 'enabled' ? selected.some(enabled) : selected.length > 0;
            return {ok: true, result: {matched, complete: true, limit: null, signature: JSON.stringify(selected.map(n => [handleFor(n).id, rule.reads.includes('text') ? text(n) : null, enabled(n)]))}, handles};
        }
        const result: {-readonly [K in keyof Results<'document.extract'>]: Results<'document.extract'>[K]} = {document: request.document, rows: [], visitedNodes: visited, complete: true, limit: null};
        for (const el of selected) {
            if (result.rows.length >= request.maxRows) { limit = 'rows'; break; }
            const row: {-readonly [K in keyof Results<'document.extract'>['rows'][number]]: Results<'document.extract'>['rows'][number][K]} = {};
            if (fields.includes('text')) { const value = catalogText(el); if (value === null) continue; row.text = value; }
            if (fields.includes('attributes')) {
                row.attributes = [];
                for (const name of rule.attributes) {
                    if (name === 'href') continue;
                    let value = name === 'checked' && el.tagName === 'INPUT' ? String(nativeChecked(el)) : el.getAttribute(name);
                    if (value === null || !clean(value)) continue;
                    if (name === 'href') { const u = new URL(value, document.baseURI); if (u.origin !== request.origin || u.pathname !== '/search/availabilityCalendar.mi' || u.username || u.password || u.hash) continue; value = u.href; }
                    if (name === 'data-marsha' && !/^[A-Z0-9]{3,10}$/.test(value)) continue;
                    row.attributes.push({name: name as NonNullable<typeof row.attributes>[number]['name'], value});
                }
            }
            if (fields.includes('echo')) {
                const id = echoId(el); if (!id) continue;
                row.echo = {id, value: el.tagName === 'INPUT' ? nativeValue(el) : text(el)!, untouched: true};
            }
            if (p.structured) {
                if (p.structured !== 'marriott.property' || authority !== 'marriott.catalog') return fail('unauthorized-projection');
                const card = cards.find(card => contains(card, el));
                const details = card ? elements.filter(n => contains(card, n) && n.matches('.details-container.standard') && safe(n)) : [];
                const metadata = card === el && el.hasAttribute('data-property') ? el : details.length === 1 && (el === card || el === details[0]) ? details[0]! : null;
                if (!metadata) return fail('unauthorized-projection');
                const raw = metadata.getAttribute('data-property');
                if (!raw || new TextEncoder().encode(raw).length > 8192) { limit = 'bytes'; continue; }
                let data: Record<string, unknown>; try { data = JSON.parse(raw); } catch { continue; }
                const keys = ['lat', 'long', 'brand', 'marshacode', 'hwsInLanguageMissing', 'currency', 'price', 'hotelName', 'propMarkerLabel', 'propMarkerBedLabel'];
                if (!data || Array.isArray(data) || Object.keys(data).sort().join(',') !== keys.sort().join(',') || data.marshacode !== metadata.getAttribute('data-marsha') || !/^[A-Z0-9]{3,10}$/.test(String(data.marshacode)) || card?.hasAttribute('data-marsha') && card.getAttribute('data-marsha') !== data.marshacode) continue;
                row.structured = {id: 'marriott.property', cells: [], facts: [{id: 'property.exact-keys', value: 'true'}, {id: 'property.marsha-equal', value: 'equal'}]};
                for (const field of ['lat', 'long', 'brand', 'marshacode', 'hotelName']) {
                    const value = data[field]; if (typeof value === 'string' && clean(value) || typeof value === 'number' && Number.isFinite(value)) row.structured.cells.push({path: [field], value});
                }
            }
            if (fields.includes('node')) row.node = handleFor(el);
            result.rows.push(row); result.visitedNodes = visited;
            if (new TextEncoder().encode(JSON.stringify(result)).length > request.maxBytes) { result.rows.pop(); limit = 'bytes'; break; }
        }
        result.complete = limit === null; result.limit = limit; result.visitedNodes = visited;
        while (result.rows.length && new TextEncoder().encode(JSON.stringify(result)).length > request.maxBytes) { result.rows.pop(); result.complete = false; result.limit = 'bytes'; }
        if (new TextEncoder().encode(JSON.stringify(result)).length > request.maxBytes) return fail('oversized');
        return {ok: true, result, handles};
    } catch (error) {
        if (error === 'incomplete' && ['document.probe', 'document.extract', 'document.snapshot', 'document.wait'].includes(request.operation)) {
            const evidence = {complete: false, limit: limit ?? 'nodes'};
            return {ok: true, handles: [], result: request.operation === 'document.wait' ? {matched: false, ...evidence, signature: ''} : request.operation === 'document.probe' ? {document: request.document, facts: [], visitedNodes: visited, ...evidence} : {document: request.document, rows: [], visitedNodes: visited, ...evidence}};
        }
        return fail(typeof error === 'string' && ['timeout', 'unauthorized-origin', 'document-changed', 'stale-handle', 'node-replaced', 'guard-failed', 'unauthorized-action', 'buffer-exhausted', 'invalid-input', 'incomplete'].includes(error) ? error as ErrorCode : 'internal-error');
    }
}
