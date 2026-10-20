import type {DocumentContext, DocumentHooks} from '../document-core.js';

/** IHG document mechanics (C1b-3), composed with document-core.ts by the
 * generated dispatcher for https://www.ihg.com documents only. Serialized
 * alone: type-only imports, every helper inside this function. */
export function ihgDocument(ctx: DocumentContext): DocumentHooks {
    const {request} = ctx;
    // Exact native IHG fallback: rendered Sign In may contain hidden
    // duplicate/private spans. This boolean never exports their contents.
    const ihgSigninKind=(el:Element):'sign-in'|'fallback'|'none'=>{
        const {text,norm,touch,setLimit}=ctx;
        const name=el.getAttribute('aria-label');if(name!==null&&name.length>256)return 'none';
        if(/^sign in(?: \/ join for free)?$/i.test(name===null?(text(el)??''):norm(name)))return 'sign-in';
        if(name===null||norm(name)!=='Account Home')return 'none';
        let rendered='';
        const walk=(node:Node,depth:number):boolean=>{
            touch(node);if(depth>64){setLimit('nodes');throw 'incomplete';}
            if(node.nodeType===3){const part=node.nodeValue??'';if(rendered.length+part.length>512){setLimit('bytes');throw 'incomplete';}rendered+=part+' ';return true;}
            if(node.nodeType!==1)return true;const n=node as Element,style=getComputedStyle(n);
            if(n.hasAttribute('hidden')||n.hasAttribute('inert')||n.getAttribute('aria-hidden')==='true'||style.display==='none'||['hidden','collapse'].includes(style.visibility))return true;
            if(n.matches('script,style,template,noscript,input,textarea,select,iframe,svg'))return false;
            for(const child of n.childNodes)if(!walk(child,depth+1))return false;return true;
        };
        return walk(el,0)&&/^sign in(?: \/ join for free)?$/i.test(norm(rendered))?'fallback':'none';
    };
    const ihgHeader=()=>{
        const {all,ancestors,visible,norm,text}=ctx;
        if(request.origin!=='https://www.ihg.com'||location.pathname!=='/hotels/us/en/reservation')throw 'unauthorized-origin';
        let signin=false,fallback=false,signout=false;
        for(const el of all('a.login-signin,a.login-signout')){
            if(!ancestors(el).some(n=>n.matches('header,[role="banner"]')&&visible(n)))continue;
            if(el.matches('a.login-signin')){const kind=ihgSigninKind(el);signin||=kind==='sign-in';fallback||=kind==='fallback';}
            if(el.matches('a.login-signout')){const name=el.getAttribute('aria-label');if(name===null||name.length<=256)signout||=/^(sign out|log out)$/i.test(norm(name??text(el)??''));}
        }
        return signout&&(signin||fallback)?'conflict':signout?'sign-out':signin?'sign-in':fallback?'fallback':'none';
    };
    return {
        // B3-U: the registered `ihg.search-presentation` rule (order, encoding and the one
        // forward `setPMCookies=true`), for document.ready/document.same probes of a results document.
        readContinuity: () => request.operation==='document.probe'&&Array.isArray(request.params.facts)&&request.params.facts.length>0&&request.params.facts.every((id:unknown)=>id==='document.ready'||id==='document.same')
            ? {origin:'https://www.ihg.com',path:'/hotels/us/en/find-hotels/hotel-search',query:['qDest','qCiD','qCoD','qCiMy','qCoMy','qAdlt','qRms','qChld','qRtP'],registeredOnly:false,presentation:[['setPMCookies','true']] as const,ignorePresentation:false,addedAfter:[['setPMCookies','true']] as const,numberedFragment:false} : undefined,
        privateRegionAllowed: (el: Element) => ctx.authority === 'ihg.sign-in-entry' && el.matches('a.login-signin'),
        probes: () => ({values: () => ({'ihg.header': ihgHeader})}),
        prepare: () => ({
            // D1-b: only IHG's own predicates; its form check stays eager.
            predicates: (el: Element): Record<string, () => boolean> => {
                const {ancestors,visible}=ctx, form = ctx.associatedForm(el);
                return {
                    'visible-native-header': () => (ancestors(el).some(n => n.matches('header,[role="banner"]') && visible(n))), 'hooked-signin-anchor': () => (el.matches('a.login-signin')&&!el.hasAttribute('disabled')&&el.getAttribute('aria-disabled')!=='true'),
                    'exact-signin-or-account-home-fallback': () => ihgSigninKind(el)!=='none',
                    'outside-form': () => (!form && !el.hasAttribute('form')), 'self-target': () => (el.tagName === 'A' && (!el.getAttribute('target') || el.getAttribute('target') === '_self') && (/^javascript:void\(0\);?$/.test((el.getAttribute('href') ?? '').trim()) || (() => { const u = new URL(el.getAttribute('href') ?? '', document.baseURI); return u.origin === request.origin && !u.username && !u.password && /^(?:\/hotels\/us\/en\/(?:reservation|login)|\/rewardsclub\/us\/en\/login)(?:[/?#]|$)/.test(u.pathname); })())),
                };
            },
            orderSelected: (selected: Element[]) => { if(ctx.authority==='ihg.sign-in-entry')selected.sort((a,b)=>Number(ihgSigninKind(a)==='fallback')-Number(ihgSigninKind(b)==='fallback')); },
        }),
    };
}
