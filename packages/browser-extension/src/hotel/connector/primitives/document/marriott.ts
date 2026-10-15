import type {DocumentContext, DocumentHooks, DocumentLateHooks, DocumentReply, NodeRef} from '../document-core.js';

/** Marriott document mechanics (C1b-3), composed with document-core.ts by the
 * generated dispatcher for https://www.marriott.com documents only. Serialized
 * alone: type-only imports, every helper inside this function. Its eager
 * preparation keeps the original order and position (former document-page.ts
 * mapped lines 365–561); it runs on Marriott documents only. */
export function marriottDocument(ctx: DocumentContext): DocumentHooks {
    const {request, fail} = ctx;
    const nativeFactIds = ['marriott.destination-hint','marriott.rate-hint','navigation.response-status','marriott.results-state'];
    // This read-only recipe is already registered for the pinned Marriott
    // results document. All decoded per-key value lists remain identical;
    // only its two exact presentation pairs and bounded numbered hash may vary.
    const presentationRead=()=>request.operation==='document.probe'&&request.params.facts.some((id:string)=>nativeFactIds.includes(id));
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
    // 9e2e6b27 account-page:312–389; fixed diagnostic only. Its policy
    // deliberately does not inherit N5 submission/enable-wait authority.
    // N1a: the same read also yields the closed form facts below (declared in
    // recovery-protocol.ts). Sign-in labels, the locked remembered username and the
    // effective action/target follow the fill resolver (account-page.ts) exactly.
    // Values, labels and notice text never leave this function; only the private
    // control references reach the recorder.
    type LoginControls={form:HTMLFormElement;username:HTMLInputElement;password:HTMLInputElement;button:HTMLElement};
    let loginControls:LoginControls|undefined;
    const marriottLoginShape=()=>{
        const {touch,setLimit,visible,norm,all,nativeValue,elements}=ctx;
        const u=new URL(request.href);
        if(u.origin!=='https://www.marriott.com'||u.pathname!=='/sign-in.mi'||u.search||u.hash||u.username||u.password)throw 'unauthorized-origin';
        const shape:Record<string,string>={reason:'untrusted',forms:'none','username-text':'none','username-email':'none','username-other':'none',passwords:'none',submits:'none','sign-in-submits':'none','username-disabled':'false','password-disabled':'false','submit-disabled':'false','action-same-origin':'false','target-own':'false',
            'notice-class':'none','submit-label-source':'none','form-method':'none','effective-action':'none','effective-target':'none','username-state':'none','username-prefill':'none','hidden-identifier':'absent','password-role':'none','password-fill':'none','username-validity':'none','password-validity':'none','submit-enabled':'none'};
        const count=(n:number)=>n===0?'none':n===1?'one':'many',result=(reason:string)=>({...shape,reason});
        const diagnosticText=(root:Element)=>{
            let value='';const visit=(node:Node,depth:number):boolean=>{
                touch(node);if(depth>64){setLimit('nodes');throw 'incomplete';}
                if(node.nodeType===3){const part=node.nodeValue??'';if(value.length+part.length>8192){setLimit('bytes');throw 'incomplete';}value+=part;return true;}
                if(node.nodeType!==1)return true;const el=node as Element;
                if(!visible(el)||el.matches('script,style,template,noscript,input,textarea,select,iframe,svg'))return false;
                return [...el.childNodes].every(child=>visit(child,depth+1));
            };return visit(root,0)?norm(value):'';
        };
        // Highest precedence first. A notice region that is too large stays unclassified
        // rather than exhausting the whole read.
        const noticeClass=()=>{
            const classes:[string,RegExp][]=[['access-denied',/^(?:access denied|forbidden|request (?:was )?(?:blocked|rejected))(?:[.!:]|$)/i],
                ['challenge',/^(?:enter (?:your |the )?(?:verification|security) code|verify your identity|security check|verify (?:that )?you are (?:a )?human|checking your browser)(?:[.!:]|$)/i],
                ['locked',/\baccount (?:is |has been )?(?:locked|suspended|disabled|deactivated)\b|\blocked out\b/i],
                ['rate-limited',/too many (?:requests|attempts|tries)|rate limit|try again (?:later|in \d)/i],
                ['credential-rejected',/(?:incorrect|invalid).*(?:email|member number|password)|(?:email|member number|password).*(?:incorrect|invalid)|we (?:don.t|do not) recognize/i],
                ['cannot-sign-in',/\b(?:can(?:no|.)?t|can not|unable to|could(?:n.t| not))\b.{0,40}\b(?:log|sign)(?:\s+(?:you|me))?\s*(?:in|on)\b/i],
                ['validation',/\b(?:is required|are required|required field|please (?:enter|provide|fill)|enter a valid|must (?:be|contain|include))\b/i]];
            const read=(root:Element)=>{
                let value='',ok=true;const visit=(node:Node,depth:number)=>{
                    if(!ok)return;touch(node);if(depth>64){ok=false;return;}
                    if(node.nodeType===3){value+=node.nodeValue??'';if(value.length>2048)ok=false;return;}
                    if(node.nodeType!==1)return;const el=node as Element;
                    if(!visible(el)||el.matches('script,style,template,noscript,input,textarea,select,iframe,svg'))return;
                    for(const child of el.childNodes)visit(child,depth+1);
                };visit(root,0);return ok?norm(value):null;
            };
            let best=classes.length+1;
            if(all('input[autocomplete="one-time-code"],iframe[title*="challenge" i],iframe[title*="captcha" i]').length)best=1;
            const alerting=(el:Element)=>el.matches('[role="alert"],[aria-live="assertive"]')||/(?:^|[\s_-])(?:error|alert)(?:$|[\s_-])/i.test(el.getAttribute('class')??'');
            for(const el of elements.filter(el=>(el.matches('h1,h2,[role="alert"],[role="status"],[aria-live="assertive"],[aria-live="polite"]')||alerting(el))&&visible(el))){
                const value=read(el);if(!value)continue;
                const found=classes.findIndex(([,pattern])=>pattern.test(value));
                if(found>=0)best=Math.min(best,found);else if(alerting(el))best=Math.min(best,classes.length);
            }
            return best<classes.length?classes[best]![0]:best===classes.length?'other-alert':'none';
        };
        try{
            shape['notice-class']=noticeClass();
            const messages=all('h1,h2,[role="alert"]').map(diagnosticText);
            if(messages.some(value=>/^(?:Access Denied|Forbidden|Request (?:was )?(?:blocked|rejected))(?:[.!:]|$)/i.test(value)||/^(?:enter (?:your |the )?(?:verification|security) code|verify your identity|security check|verify (?:that )?you are human)(?:[.!:]|$)/i.test(value)||/(?:incorrect|invalid).*(?:email|member number|password)|(?:email|member number|password).*(?:incorrect|invalid)|we (?:don.t|do not) recognize/i.test(value))||all('input[autocomplete="one-time-code"],iframe[title*="challenge" i],iframe[title*="captcha" i]').length)return result('notice');
            const forms=all('form').filter(form=>all('input[type="password"]').some(el=>form.contains(el)));shape.forms=count(forms.length);
            if(forms.length!==1)return result(forms.length?'forms-many':'forms-none');
            const form=forms[0]! as HTMLFormElement,inputs=all('input').filter(el=>form.contains(el)) as HTMLInputElement[];
            const texts=inputs.filter(el=>el.matches('input[type="text"]')),emails=inputs.filter(el=>el.type==='email'),others=inputs.filter(el=>!el.matches('input[type="text"]')&&!['email','password','hidden','submit','button','checkbox','radio','image','reset','file'].includes(el.type));
            const passwords=inputs.filter(el=>el.matches('input[type="password"]')),submits=all('button[type="submit"],input[type="submit"]').filter(el=>form.contains(el));
            // The fill resolver's label: an input's value, else innerText, aria-label, textContent.
            const labelSource=(el:Element)=>el.tagName==='INPUT'?'value':(el as HTMLElement).innerText?'inner-text':el.getAttribute('aria-label')?'aria-label':'text-content';
            const signin=submits.filter(el=>{const raw=(el.tagName==='INPUT'?nativeValue(el):(el as HTMLElement).innerText||el.getAttribute('aria-label')||el.textContent)??'';if(raw.length>8192){setLimit('bytes');throw 'incomplete';}return /^sign in$/i.test(raw.replace(/\s+/g,' ').trim());});
            Object.assign(shape,{'username-text':count(texts.length),'username-email':count(emails.length),'username-other':count(others.length),passwords:count(passwords.length),submits:count(submits.length),'sign-in-submits':count(signin.length)});
            const sameOrigin=(raw:string|null)=>{try{return new URL(raw||location.href,document.baseURI).origin==='https://www.marriott.com'}catch{return false}},ownTarget=(raw:string|null)=>!raw||raw==='_self';
            const username=texts.length===1?texts[0]:undefined,password=passwords.length===1?passwords[0]:undefined,button=signin.length===1?signin[0]:undefined;
            shape['username-disabled']=String(!!username&&(username.disabled||username.readOnly||username.matches(':disabled')));shape['password-disabled']=String(!!password&&(password.disabled||password.readOnly||password.matches(':disabled')));shape['submit-disabled']=String(!!button&&button.matches(':disabled'));
            shape['action-same-origin']=String(sameOrigin(form.getAttribute('action'))&&(!button||sameOrigin(button.getAttribute('formaction')||form.getAttribute('action'))));shape['target-own']=String(ownTarget(form.getAttribute('target'))&&(!button||ownTarget(button.getAttribute('formtarget'))));
            // N1a form facts, all closed classes.
            const keyword=(raw:string|null)=>{const v=(raw??'').trim().toLowerCase();return ['get','post','dialog'].includes(v)?v:null;};
            shape['submit-label-source']=signin.length===1?labelSource(signin[0]!):signin.length?'many':'none';
            shape['form-method']=button?.hasAttribute('formmethod')?keyword(button.getAttribute('formmethod'))??'get':keyword(form.getAttribute('method'))??'get';
            shape['effective-action']=sameOrigin(button?.hasAttribute('formaction')?button.getAttribute('formaction'):form.getAttribute('action'))?'same-origin':'foreign';
            const target=(button?.getAttribute('formtarget')??form.getAttribute('target')??document.querySelector('base[target]')?.getAttribute('target')??'').toLowerCase();
            shape['effective-target']=target===''||target==='_self'?'own':'other';
            const state=(el:HTMLInputElement)=>el.disabled||el.matches(':disabled')?'disabled':el.readOnly?'readonly':'editable';
            if(username){shape['username-state']=state(username);shape['username-prefill']=nativeValue(username).length?'prefilled':'empty';shape['username-validity']=username.validity.valid?'valid':'invalid';}
            if(password){const role=password.getAttribute('autocomplete');shape['password-role']=role==='current-password'||role==='new-password'?role:'unspecified';shape['password-fill']=nativeValue(password).length?'filled':'empty';shape['password-validity']=password.validity.valid?'valid':'invalid';}
            if(button)shape['submit-enabled']=!button.matches(':disabled')&&button.getAttribute('aria-disabled')!=='true'?'enabled':'disabled';
            const hidden=elements.filter(el=>el.matches('input[type="hidden"]')&&form.contains(el)) as HTMLInputElement[],named=hidden.filter(el=>/user|login|member|email|account|ident|consumer/i.test((el.getAttribute('name')??'')+' '+el.id));
            shape['hidden-identifier']=named.length?named.some(el=>nativeValue(el).length)?'present':'empty':hidden.length?'unknown':'absent';
            // The fill resolver keeps a locked, prefilled username untouched.
            const locked=!!username&&shape['username-state']!=='editable'&&shape['username-prefill']==='prefilled';
            if(!username)return result('username-count');if(!password)return result('password-count');if(!button)return result('submit-count');
            if(!username.isConnected||!password.isConnected||!button.isConnected||username.form!==form||password.form!==form||(button as HTMLButtonElement).form!==form)return result('detached');
            loginControls={form,username,password,button:button as HTMLElement};
            if(shape['username-disabled']==='true'&&!locked||shape['password-disabled']==='true')return result('field-disabled');if(shape['submit-disabled']==='true')return result('submit-disabled');if(shape['action-same-origin']!=='true')return result('action-foreign');if(shape['target-own']!=='true')return result('target-foreign');return result('ready');
        }catch(error){if(['incomplete','timeout','document-changed','unauthorized-origin'].includes(error as string))throw error;return result('read-failed');}
    };
    // N1a event recorder, armed by the first read of a `marriott.login-event.*` fact
    // in this document and kept for its lifetime (ISOLATED world, invisible to the
    // page). It keeps closed flags only: never an event payload, target or value.
    const loginEventNames=['focus','beforeinput','input','change','blur','click','submit','invalid'];
    const loginEvents=(shape:Record<string,string>)=>{
        type Recorder={controls:LoginControls|undefined;notice:string;events:Record<string,{trusted:boolean;synthetic:boolean}>;cancelled:boolean;proceeded:boolean;error:boolean};
        const scope=globalThis as typeof globalThis&{__hotelMarriottLoginRecorderV1?:{document:Document;recorder:Recorder}};
        let recorder=scope.__hotelMarriottLoginRecorderV1?.document===document?scope.__hotelMarriottLoginRecorderV1.recorder:undefined,armed=false;
        if(!recorder){
            const r:Recorder={controls:loginControls,notice:shape['notice-class']!,events:Object.fromEntries(loginEventNames.map(name=>[name,{trusted:false,synthetic:false}])),cancelled:false,proceeded:false,error:false};
            // Events whose target lies in a form holding a password input.
            const relevant=(event:Event)=>{const t=event.target as Element|null;const form=t&&typeof t.closest==='function'?t.closest('form'):null;return !!form&&!!form.querySelector('input[type="password"]');};
            for(const name of loginEventNames)window.addEventListener(name,event=>{if(relevant(event))r.events[name]![event.isTrusted?'trusted':'synthetic']=true;},true);
            window.addEventListener('submit',event=>{if(relevant(event)){if(event.defaultPrevented)r.cancelled=true;else r.proceeded=true;}},false);
            // Script errors target the window; resource load errors target elements.
            window.addEventListener('error',event=>{if(event.target===window)r.error=true;},true);
            window.addEventListener('unhandledrejection',()=>{r.error=true;},true);
            scope.__hotelMarriottLoginRecorderV1={document,recorder:r};recorder=r;armed=true;
        }
        const r=recorder,flag=(a:boolean,b:boolean,one:string,two:string)=>a&&b?'both':a?one:b?two:'not-seen';
        const before=r.controls,now=loginControls;
        const facts:Record<string,string>={recorder:armed?'armed':'recording','submit-default':flag(r.cancelled,r.proceeded,'cancelled','not-cancelled'),'page-error':r.error?'seen':'not-seen',
            'control-continuity':!before||!now?'none':before.form===now.form&&before.username===now.username&&before.password===now.password&&before.button===now.button?'same':'replaced',
            'notice-change':r.notice===shape['notice-class']?'unchanged':'changed'};
        for(const name of loginEventNames)facts[name]=flag(r.events[name]!.trusted,r.events[name]!.synthetic,'trusted','synthetic');
        return facts;
    };
    const probes=()=>{
        const {p,elements,safe,ancestors,all,clean,norm,text}=ctx;
        // Reviewed results-page.ts:230–239,552–573 (d30a7c4), r7/r10
        // fixtures: structural hints never inspect native values or text.
        const nativeFacts=p.facts.some((id:string)=>nativeFactIds.includes(id));
        const root=ctx.root;
        const ready=()=>['interactive','complete'].includes(document.readyState)&&document.documentElement===root;
        // The refusal precedes the core control scan (pre-split order); facts use that scan.
        const values=(controls:Element[])=>{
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
        const values:Record<string,()=>unknown>={'marriott.destination-hint':()=>String(hintDestination()),'marriott.rate-hint':()=>String(hintRate()),'navigation.response-status':responseStatus,'marriott.results-state':resultsState};
        let marriottShape:Record<string,string>|undefined;
        for(const id of p.facts)if(id.startsWith('marriott.login-shape.'))values[id]=()=>{marriottShape??=marriottLoginShape();return marriottShape[id.slice('marriott.login-shape.'.length)];};
        let marriottEvents:Record<string,string>|undefined;
        for(const id of p.facts)if(id.startsWith('marriott.login-event.'))values[id]=()=>{marriottShape??=marriottLoginShape();marriottEvents??=loginEvents(marriottShape);return marriottEvents[id.slice('marriott.login-event.'.length)];};
        return values;
        };
        return {values,
            refuse:()=>nativeFacts&&(request.origin!=='https://www.marriott.com'||location.pathname!=='/search/findHotels.mi')?'unauthorized-origin' as const:null,
            ready:()=>nativeFacts&&!ready()?'document-changed' as const:null,
            after:()=>nativeFacts&&!ready()?'document-changed' as const:null};
    };
    const prepare=():DocumentLateHooks=>{
        const {state,p,authority,effect,elements,setLimit,clean,norm,ancestors,visible,metadata,sensitive,privateRegion,associatedForm,formSafe,safe,contains,text,label,nativeValue,nativeChecked,enabled,all}=ctx;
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
                if(raw.length>8192){setLimit('bytes');return null;}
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
        const numberedFragment = () => !url.searchParams.has('page') && /^#\/[0-9]+\/$/.test(url.hash);
        const paginationTarget = (el: Element): boolean => {
            if (el.tagName === 'BUTTON') return el.getAttribute('type') === 'button' && !el.hasAttribute('formaction');
            if (el.tagName !== 'A' || el.getAttribute('target') && el.getAttribute('target') !== '_self') return false;
            try {
                const target = new URL(el.getAttribute('href') ?? '', document.baseURI), current = new URL(request.href);
                if (target.origin !== current.origin || target.pathname !== '/search/findHotels.mi' || target.username || target.password) return false;
                // Numbered-fragment page (Ruling 2): a fragment-only control keeps the current query exactly; the fragment number is never read.
                if (numberedFragment() && !target.searchParams.has('page') && (target.hash === '' || /^#\/[0-9]+\/$/.test(target.hash))) { target.searchParams.sort(); current.searchParams.sort(); return target.search === current.search; }
                if (target.hash || target.searchParams.getAll('page').length !== 1 || Number(target.searchParams.get('page')) !== Number(current.searchParams.get('page') ?? '1') + 1) return false;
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
            const names = all('button:not([type])').filter(n => { const value = rateLabel(n); return value !== null && value !== 'Go To Details opens in New window'; });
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
        const roomName = (el: Element): string | null => { const names = headings.filter(n => contains(el, n) && !hotelHeadings.includes(n)); return names.length === 1 ? text(names[0]!) : null; };
        const predicates = (el: Element): Record<string, () => boolean> => {
            const card = roomCard(el), header = headers.find(n => contains(n, el)), form = associatedForm(el);
            const exact = (v: string) => label(el) === v;
            return {
                'bounded-public-property-rate-pair': () => (rateLinks.includes(el)), 'guarded-property-and-nightly-rate': () => (rateLinks.includes(el)),
                'public-hotel-search-region': () => (!!searchRoot && (contains(searchRoot, el) || listboxes.some(n => contains(n, el))) || authority === 'marriott.query-echo' && url.pathname === '/search/findHotels.mi' && !!destination && dates.length > 0 && guests.length === 1 && controlId(el) !== null),
                'unique-labelled-destination-textbox': () => (unique(destinations, el)), 'safe-associated-form': () => (formSafe(el)), 'no-sensitive-sibling-control': () => (!!searchRoot && noSensitive(searchRoot)),
                'listbox-associated-with-destination': () => (unique(listboxes) && contains(listboxes[0]!, el)), 'public-place-option': () => (el.getAttribute('role') === 'option' && enabled(el) && text(el) !== null),
                'no-history-option': () => (!ancestors(el).some(n => /recent|saved|history/i.test(metadata(n)))),
                'unique-find-hotels-button': () => (unique(findButtons, el)), 'validated-search-only-controls': () => (!!searchForm && form === searchForm && dates.some(n => contains(searchForm, n)) && guests.some(n => contains(searchForm, n)) && noSensitive(searchForm) || !form && !!nativeRoot && contains(nativeRoot,el) && noSensitive(nativeRoot)), 'same-origin-search-target': () => (searchTarget(el)),
                'public-hotel-results-region': () => (resultsRegion), 'property-card-or-results-summary': () => (cards.some(n => contains(n, el)) || summaries.some(n => contains(n, el))), 'correlated-public-query': () => (queryAgrees()),
                'unique-native-pagination': () => (unique(pagination)), 'active-page-matches': () => (unique(activePages) && /^\d+$/.test(text(activePages[0]!) ?? '') && (Number(text(activePages[0]!) ?? '') === Number(url.searchParams.get('page') ?? '1') || numberedFragment())),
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
        return {
            predicates,
            destinationObserve: (): DocumentReply => {
                const own = state.ownDestination;
                if (!own?.clicked || !own.selected || !destination || !safe(destination) || !formSafe(destination)) return fail('guard-failed');
                const value = nativeValue(destination); // Reobserve after the click; never return this value.
                if (value.length > 160) return fail('incomplete');
                const normalized = (v:string) => v.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu,'').toLowerCase();
                const catalog = invalidCatalog || listboxes.length > 1 ? 'ambiguous' : listboxes.length === 1 ? 'visible' : 'dismissed';
                return {ok:true,handles:[],result:{document:request.document,rawChanged:value !== own.before,normalizedEqual:normalized(value) === normalized(own.selected),nodeReplaced:destination !== own.node,catalog}};
            },
            reacquire: (ref: NodeRef): Element => {
                if (request.operation !== 'document.extract' || authority !== 'marriott.room-rates' || !request.allowRoomReacquisition || !ref.room?.armed || Date.now() - ref.room.capturedAt > 8000) throw 'node-replaced';
                if ((tax.length === 1 ? nativeChecked(tax[0]!) : null) !== ref.room.taxes || (points.length === 1 ? nativeChecked(points[0]!) : null) !== ref.room.points) throw 'node-replaced';
                const replacements = elements.filter(n => roomCard(n) === n && ctx.allowed(n, 'text') && roomName(n) === ref.room!.name && rateButtons.filter(b => !contains(n, b)).length >= ref.room!.outside);
                if (replacements.length !== 1 || [...state.nodes.values()].some(r => r !== ref && r.node !== replacements[0] && r.room?.name === ref.room!.name)) throw 'node-replaced';
                return replacements[0]!;
            },
            detachedAllowed: (detached: NodeRef[], el: Element) => authority === 'marriott.destination' || authority === 'marriott.room-rates' && !!request.allowRoomReacquisition && detached.some(ref => ref.room?.armed && ref.room.name === roomName(el) && Date.now() - ref.room.capturedAt <= 8000),
            beforeHandle: (el: Element) => {
                if (authority === 'marriott.destination' && state.destination && state.destination !== el) {
                    if (state.destination.isConnected || state.written.has(state.destination) || state.destinationReacquisitions >= 1) throw 'node-replaced';
                    state.destinationReacquisitions++;
                }
                if (authority === 'marriott.destination') state.destination = el;
            },
            room: (el: Element): Partial<NodeRef> => {
                const name = authority === 'marriott.room-rates' ? roomName(el) : null;
                return name ? {room: {name, outside: rateButtons.filter(b => !contains(el, b)).length, capturedAt: Date.now(), armed: false, taxes: tax.length === 1 ? nativeChecked(tax[0]!) : null, points: points.length === 1 ? nativeChecked(points[0]!) : null}} : {};
            },
            beforeEffect: (node: Element) => {
                if (authority === 'marriott.suggestions' && elements.filter(el=>el.getAttribute('role')==='option' && listboxes.some(box=>contains(box,el)) && safe(el) && text(el)===text(node)).length !== 1) return 'guard-failed';
                if (authority === 'marriott.suggestions' && !p.guards.some((g: any) => g.kind === 'text-equals' && g.value === text(node))) return 'guard-failed';
                return null;
            },
            onObserveArm: (observedRoot: NodeRef | undefined) => {
                if (observedRoot?.room && p.observe.authority === 'marriott.room-rates') { observedRoot.room.armed = true; observedRoot.room.capturedAt = Date.now(); observedRoot.room.taxes = authority === 'marriott.taxes' ? true : tax.length === 1 ? nativeChecked(tax[0]!) : null; observedRoot.room.points = authority === 'marriott.points-toggle' ? true : points.length === 1 ? nativeChecked(points[0]!) : null; }
            },
            onFill: (node: Element) => { state.echoWrites.add('marriott.destination'); state.ownDestination = {node,value:p.value}; },
            onClick: (node: Element) => {
                // A suggestion writes the destination even if its handler
                // replaces that control. Search and points clicks do not
                // write the independent stay/guest query echoes.
                if (authority === 'marriott.suggestions') {
                    if (!destination || state.ownDestination?.node !== destination) throw 'guard-failed';
                    state.ownDestination.selected = text(node)!; state.ownDestination.before = state.ownDestination.value; state.ownDestination.clicked = true;
                    state.written.add(destination); state.echoWrites.add('marriott.destination');
                }
            },
            rowText: catalogText,
            rowAttribute: (name: string, value: string) => !(name === 'data-marsha' && !/^[A-Z0-9]{3,10}$/.test(value)),
            rowEcho: (el: Element) => {
                const id = echoId(el); if (!id) return null;
                return {id, value: el.tagName === 'INPUT' ? nativeValue(el) : text(el)!};
            },
            rowStructured: (el: Element, row: Record<string, any>) => {
                if (p.structured !== 'marriott.property' || authority !== 'marriott.catalog') return 'unauthorized';
                const card = cards.find(card => contains(card, el));
                const details = card ? elements.filter(n => contains(card, n) && n.matches('.details-container.standard') && safe(n)) : [];
                const metadata = card === el && el.hasAttribute('data-property') ? el : details.length === 1 && (el === card || el === details[0]) ? details[0]! : null;
                if (!metadata) return 'unauthorized';
                const raw = metadata.getAttribute('data-property');
                if (!raw || new TextEncoder().encode(raw).length > 8192) { setLimit('bytes'); return 'skip'; }
                let data: Record<string, unknown>; try { data = JSON.parse(raw); } catch { return 'skip'; }
                const keys = ['lat', 'long', 'brand', 'marshacode', 'hwsInLanguageMissing', 'currency', 'price', 'hotelName', 'propMarkerLabel', 'propMarkerBedLabel'];
                if (!data || Array.isArray(data) || Object.keys(data).sort().join(',') !== keys.sort().join(',') || data.marshacode !== metadata.getAttribute('data-marsha') || !/^[A-Z0-9]{3,10}$/.test(String(data.marshacode)) || card?.hasAttribute('data-marsha') && card.getAttribute('data-marsha') !== data.marshacode) return 'skip';
                row.structured = {id: 'marriott.property', cells: [], facts: [{id: 'property.exact-keys', value: 'true'}, {id: 'property.marsha-equal', value: 'equal'}]};
                for (const field of ['lat', 'long', 'brand', 'marshacode', 'hotelName']) {
                    const value = data[field]; if (typeof value === 'string' && clean(value) || typeof value === 'number' && Number.isFinite(value)) row.structured.cells.push({path: [field], value});
                }
                return 'ok';
            },
        };
    };
    return {presentationRead, equivalentPresentation, linkAuthority: (authority: string) => authority === 'marriott.rate-link', probes, prepare};
}
