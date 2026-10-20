import type {DocumentContext, DocumentHooks} from '../document-core.js';

/** Hilton document mechanics (C1b-3), composed with document-core.ts by the
 * generated dispatcher for https://www.hilton.com documents only. Serialized
 * alone: type-only imports, every helper inside this function. Hilton
 * registers no document authority; it implements the shared login.* facts and
 * the only reference-page matcher (Ruling 3 D1-c). */
export function hiltonDocument(ctx: DocumentContext): DocumentHooks {
    // Ruling 2: closed diagnostic facts for the existing Hilton form reader.
    // This private classifier grants no generic extraction/fill/submit right.
    const hiltonLoginFacts = () => {
        const {elements,touch,visible,norm,nativeValue,enabled}=ctx;
        const result=(shape:string,submit='none',settled=true)=>({shape,submit,settled});
        if(location.origin!=='https://www.hilton.com')return result('none');
        if(document.readyState!=='interactive'&&document.readyState!=='complete')return result('none','none',false);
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
    const {request}=ctx;
    return {
        // B3-U: the registered `hilton.rooms-continuity` rule (key order and encoding
        // of equal values only), for document.ready/document.same probes of a rooms document.
        readContinuity: () => request.operation==='document.probe'&&Array.isArray(request.params.facts)&&request.params.facts.length>0&&request.params.facts.every((id:unknown)=>id==='document.ready'||id==='document.same')
            ? {origin:'https://www.hilton.com',path:'/en/book/reservation/rooms/',query:['ctyhocn','arrivalDate','departureDate','room1NumAdults','displayCurrency'],registeredOnly:true,presentation:[],ignorePresentation:false,addedAfter:[],numberedFragment:false} : undefined,
        loginFacts: hiltonLoginFacts,
        referencePage: () => document.title === 'Hilton Page Reference Code' ? 'true' : 'false',
    };
}
