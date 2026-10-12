import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {AsyncLocalStorage} from 'node:async_hooks';
import vm from 'node:vm';
import {JSDOM} from 'jsdom';
import ts from 'typescript';
import type {TestContext, TestOptions} from 'node:test';

/** Original tests run with their real assertions and TestContext in the host
 * realm. Only registration and observational fixture boundaries are intercepted.
 * Provider exports used as identity tokens are never replaced. */
export interface PageTrace {
    id:string; caseId:string; callId:number; name:string; contextId:number; fixtureInputs?:{binding:string;args:any[]}; args:unknown[]; href?:string; origin?:string; pathname?:string; html?:string; result?:any; error?:unknown;
    requests:RequestTrace[]; env?:unknown; ihg?:unknown; cookie?:string; afterHtml?:string; afterHref?:string;
}
export interface EvidenceRead {path:(string|number)[];value:unknown;kind:'scalar'|'container'|'absent'|'length'|'presence';via:'parse'|'get'|'descriptor'|'length'|'has'}
export interface RequestTrace {id:string; url:string; init:any; status?:number; headers?:Record<string,string>; chunks:Uint8Array[]; text?:string; finished:boolean; parseOutcome?:'valid'|'invalid'; redirected?:boolean; responseUrl?:string; error?:unknown; bodyState?:'unread'|'absent'|'complete'|'read-error'|'partial'; responseType?:string; afterCookie?:unknown; afterHref?:string; afterOrigin?:string; response?:Response; source?:{env?:unknown;ihg?:unknown;apigee?:unknown;key?:unknown;cookie?:unknown;cache?:unknown;uuid?:unknown}; reads?:EvidenceRead[]}
/** Frozen fixture witness metadata contains kinds/access paths, never raw bodies
 * or scalar values. A missing observer, parse or read therefore fails the gate. */
export function responseWitness(request:RequestTrace){
    const kind=(v:unknown)=>v===undefined?'absent':v===null?'null':Array.isArray(v)?'array':typeof v;
    const rows=(request.reads??[]).map(r=>[r.path,r.via,r.kind,kind(r.value),...(['length','presence'].includes(r.kind)?[r.value]:[])]).sort((a,b)=>{const left=JSON.stringify(a),right=JSON.stringify(b);return left<right?-1:left>right?1:0});
    return {body:request.bodyState??'unread',parse:request.parseOutcome??'unattempted',reads:rows.length,sha256:createHash('sha256').update(JSON.stringify(rows)).digest('hex')};
}
export interface ReplayCase {id:string; name:string; options:TestOptions; run:(t:TestContext)=>unknown; traces:PageTrace[]}
const known = new Set(['hiltonPage','hiltonLoginShape','hiltonNativeConfig','hiltonNativeAccount','hiltonCatalogPage','hiltonNativePrices','ihgAccountPage','ihgAccountDocument','ihgDestinationRedirectPage','ihgCatalogPage','ihgOffersPage','marriottAccountPage','marriottDestinationPage','marriottPublicPricePage','marriottPrepareResultsPage','marriottPaginationNext','marriottRoomPage','marriottRecoveryPage']);
const nativeDom = new JSDOM('');
const nativeQueryAll = nativeDom.window.Document.prototype.querySelectorAll;
const nativeInputValue = Object.getOwnPropertyDescriptor(nativeDom.window.HTMLInputElement.prototype,'value')!.get!;
nativeDom.window.close();
const own=(v:any,k:string)=>{try{return v && Object.getOwnPropertyDescriptor(v,k)?.value}catch{return undefined}};
const plain=(v:any, seen=new Set<object>()):any=>{
    if(v===null||['string','number','boolean'].includes(typeof v))return v;
    if(!v||typeof v!=='object'||seen.has(v))return undefined;
    seen.add(v);const out:any=Array.isArray(v)?[]:{};
    for(const key of Object.keys(v)){const d=Object.getOwnPropertyDescriptor(v,key);if(d&&'value'in d)out[key]=plain(d.value,seen);}
    seen.delete(v);return out;
};
const html=(context:any):string|undefined=>{
    // Only a genuine DOM document has markup. Never invoke synthetic fixture
    // document getters (they assert exact reads and early-exit behavior).
    const document=own(context,'document') ?? context?.window?.document;
    if(!document?.documentElement?.outerHTML)return undefined;
    const copy=document.documentElement.cloneNode(true);
    const inputs=nativeQueryAll.call(document,'input');
    copy.querySelectorAll('input').forEach((node:any,index:number)=>{
        const original=inputs[index]! as HTMLInputElement;if(!['password','email','tel','hidden'].includes(original.type))node.setAttribute('value',nativeInputValue.call(original));
    });
    return copy.outerHTML;
};

export interface FixtureDriver {names:readonly string[]; dispatch:(name:string,args:any[],context:any,dom:JSDOM|undefined,original:()=>any,input?:{binding:string;args:any[]})=>any; assertions?:(original:any)=>any; wrapFetch?:(original:Function,scope:any)=>Function;fixtureInput?:(binding:string,args:any[])=>void}
export async function originalProviderCases(file:URL, bindings?:{names:readonly string[]; into:Record<string,any>},driver?:FixtureDriver):Promise<ReplayCase[]> {
    const doms=new WeakMap<object,JSDOM>();
    const require=createRequire(file), cases:ReplayCase[]=[], active=new AsyncLocalStorage<PageTrace>(), owner=new AsyncLocalStorage<ReplayCase>(),fixtureInput=new AsyncLocalStorage<{binding:string;args:any[]}>();
    const completed=new WeakMap<object,Set<RequestTrace>>(), parsed=new WeakMap<RequestTrace,Map<string,EvidenceRead>>();
    const contexts=new WeakMap<object,any>(), ids=new WeakMap<object,number>(), reads=new WeakMap<object,Map<string,unknown>>();let nextId=0;const calls=new WeakMap<object,number>();
    const readReturn=(receiver:object,key:string,value:unknown)=>{
        const values=reads.get(receiver)??new Map();values.set(key,plain(value));reads.set(receiver,values);
        const trace=active.getStore(),last=trace?.requests.at(-1);if(key==='cookie'&&last)last.afterCookie=plain(value);if(key==='href'&&last&&typeof value==='string')last.afterHref=value;if(key==='origin'&&last&&typeof value==='string')last.afterOrigin=value;
        return value;
    };
    const observe=(fn:Function,name:string,context:any)=>new Proxy(fn,{apply(target,self,args){
        const current=owner.getStore();
        // Explicit lexical fixture bindings can drive fresh primitives outside
        // an original callback. Only a named driver dispatches; no legacy trace
        // or request witness is manufactured for that independent execution.
        if(!current)return driver?.names.includes(name)?driver.dispatch(name,args,context,doms.get(context?.window??context),()=>Reflect.apply(target,self,args),fixtureInput.getStore()):Reflect.apply(target,self,args);
        let markup:string|undefined;try{markup=html(context)}catch{/* Dynamic fixture gets a dedicated replay, never fabricate markup. */}
        if(!ids.has(context))ids.set(context,++nextId);
        const callId=(calls.get(context)??0)+1;calls.set(context,callId);
        const trace:PageTrace={id:current.id+'/'+ids.get(context)+'/'+callId,caseId:current.id,callId,name,contextId:ids.get(context)!,args:plain(args)??[],fixtureInputs:plain(fixtureInput.getStore()),html:markup,href:context?.location?.href,origin:context?.location?.origin,pathname:context?.location?.pathname,requests:[],env:plain(own(context,'__ENV')),ihg:plain(own(context,'IHG_Page'))};
        current.traces.push(trace);
        const finish=(result:any)=>{trace.result=plain(result);try{trace.afterHtml=html(context);trace.afterHref=context?.location?.href}catch{}return result};
        return active.run(trace,()=>{try{const result=driver?.names.includes(name)?driver.dispatch(name,args,context,doms.get(context?.window??context),()=>Reflect.apply(target,self,args),fixtureInput.getStore()):Reflect.apply(target,self,args);if(result && typeof result.then==='function'){void result.then(finish,(error:unknown)=>{trace.error=error});return result;}return finish(result)}catch(error){trace.error=error;throw error}});
    }});
    const wrappedFetch=new WeakSet<Function>();
    const tapFetch=(fetch:Function,context?:any):Function=>{if(wrappedFetch.has(fetch))return fetch;const wrapped=function(this:unknown,...args:any[]){
        const trace=active.getStore();if(!trace)return Reflect.apply(fetch,this,args);
        const document=own(context,'document');
        const request:RequestTrace={id:trace.id+'/request/'+trace.requests.length,url:String(args[0]),init:plain(args[1]),chunks:[],finished:false,bodyState:'unread',source:{env:plain(own(context,'__ENV')),ihg:plain(own(context,'IHG_Page')),apigee:plain(own(context,'APIGEE_ENDPOINT')),key:plain(own(context,'APIGEE_APIKEY_VALUE')),cookie:document&&(reads.get(document)?.get('cookie')??own(document,'cookie')),cache:reads.get(own(context,'sessionStorage'))?.get('ohwCacheId'),uuid:reads.get(own(context,'crypto'))?.get('randomUUID')}};trace.requests.push(request);
        const tap=(response:any)=>{
            Object.defineProperty(request,'response',{value:response});request.headers={};
            return new Proxy(response,{get(target,key){
                if(key==='status'){const value=Reflect.get(target,key,target);request.status=value;return value;}
                if(key==='headers'){const headers=Reflect.get(target,key,target);return new Proxy(headers,{get(h,k){const value=Reflect.get(h,k,h);return k==='get'?function(name:string){const result=Reflect.apply(value,h,[name]);if(result!==null&&result!==undefined)request.headers![name.toLowerCase()]=result as string;return result}:typeof value==='function'?value.bind(h):value}});}
                if(key==='body'){const body=Reflect.get(target,key,target);if(body===null){request.bodyState='absent';return null;}if(!body)return body;return new Proxy(body,{get(stream,field){
                    if(field==='getReader')return (...args:any[])=>{
                        const reader:any=Reflect.apply(stream.getReader,stream,args);
                        return new Proxy(reader,{get(r,part){
                            if(part==='read')return (...args:any[])=>(Reflect.apply(r.read,r,args) as Promise<any>).then((chunk:any)=>{if(chunk.done){request.finished=true;request.bodyState='complete';{const key=contexts.get(context)??context;const pending=completed.get(key)??new Set<RequestTrace>();pending.add(request);completed.set(key,pending);}}else {request.chunks.push(new Uint8Array(chunk.value));request.bodyState='partial';}return chunk;},(error:unknown)=>{request.bodyState='read-error';throw error;});
                            const value=Reflect.get(r,part,r);return typeof value==='function'?value.bind(r):value;
                        }});
                    };const value=Reflect.get(stream,field,stream);return typeof value==='function'?value.bind(stream):value;
                }});}
                if(key==='text')return (...args:any[])=>(Reflect.apply(target.text,target,args) as Promise<any>).then((text:string)=>{request.text=text;request.finished=true;request.bodyState='complete';{const key=contexts.get(context)??context;const pending=completed.get(key)??new Set<RequestTrace>();pending.add(request);completed.set(key,pending);}return text},(error:unknown)=>{request.bodyState='read-error';throw error});
                const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
            }});
        };
        const result=Reflect.apply(fetch,this,args);
        return result.then(tap,(error:unknown)=>{request.error=error;throw error});
    };wrappedFetch.add(wrapped);return wrapped;};
    const fixtureDefineProperty=(target:any,key:PropertyKey,descriptor:PropertyDescriptor)=>Object.defineProperty(target,key,key==='fetch'&&typeof descriptor.value==='function'?{...descriptor,value:tapFetch(driver?.wrapFetch?.(descriptor.value,target)??descriptor.value,target)}:descriptor);
    const parsedContexts=new WeakSet<object>();
    const observeResponseReads=(context:any)=>{
        if(parsedContexts.has(context))return;parsedContexts.add(context);
        const json=vm.runInContext('JSON',context),parse=json.parse;
        json.parse=function(raw:string,...rest:any[]){
            const trace=active.getStore(),pending=completed.get(contexts.get(context)??context);
            const matches=[...(pending??[])].filter(request=>trace?.requests.includes(request)&&(request.text??new TextDecoder().decode(Buffer.concat(request.chunks)))===raw);
            if(matches.length>1)throw Error('Ambiguous original JSON response attribution');
            const request=matches[0];if(request)pending!.delete(request);
            let value:any;try{value=Reflect.apply(parse,this,[raw,...rest]);if(request)request.parseOutcome='valid';}catch(error){if(request)request.parseOutcome='invalid';throw error;}if(!request)return value;
            const cells=parsed.get(request)??new Map<string,EvidenceRead>();parsed.set(request,cells);request.reads??=[];
            const proxies=new WeakMap<object,any>();
            const record=(v:any,path:(string|number)[],kind:EvidenceRead['kind'],via:EvidenceRead['via'])=>{
                const key=JSON.stringify([path,kind,via]);if(!cells.has(key)){const cell={path,value:v,kind,via};cells.set(key,cell);request.reads!.push(cell);}
            };
            const capture=(v:any,path:(string|number)[],via:EvidenceRead['via']):any=>{
                const container=v!==null&&typeof v==='object';
                if(typeof v!=='function')record(v,path,v===undefined?'absent':container?'container':'scalar',via);
                if(!container)return v;const prior=proxies.get(v);if(prior)return prior;
                const childPath=(key:string)=>[...path,Array.isArray(v)&&/^\d+$/.test(key)?Number(key):key];
                const proxy=new Proxy(v,{
                    get(target,key,receiver){
                        const child=Reflect.get(target,key,receiver);if(typeof key!=='string')return child;
                        if(Array.isArray(target)&&key==='length'){record(child,path,'length','length');return child;}
                        if(Object.hasOwn(target,key)||!(key in target))return capture(child,childPath(key),'get');
                        return child;
                    },
                    getOwnPropertyDescriptor(target,key){
                        const d=Reflect.getOwnPropertyDescriptor(target,key);if(typeof key!=='string')return d;
                        if(!d){record(undefined,childPath(key),'absent','descriptor');return d;}
                        if(Array.isArray(target)&&key==='length'){record(d.value,path,'length','length');return d;}
                        return 'value'in d?{...d,value:capture(d.value,childPath(key),'descriptor')}:d;
                    },
                    has(target,key){const present=Reflect.has(target,key);if(typeof key==='string')record(present,childPath(key),'presence','has');return present;}
                });proxies.set(v,proxy);return proxy;
            };return capture(value,[],'parse');
        };
    };
    const observedVm={...vm,
        createContext(sandbox:any={},...args:any[]){
            for(const [receiver,key,record]of [[own(sandbox,'sessionStorage'),'getItem','ohwCacheId'],[own(sandbox,'crypto'),'randomUUID','randomUUID']]as const){const fn=own(receiver,key);if(typeof fn==='function')receiver[key]=new Proxy(fn,{apply(target,self,args){const value=Reflect.apply(target,self,args);return readReturn(receiver,record,value)}});}
            if(typeof sandbox.fetch==='function')sandbox.fetch=tapFetch(sandbox.fetch,sandbox);const context=Reflect.apply(vm.createContext,vm,[sandbox,...args]);contexts.set(context,context);observeResponseReads(context);return context;},
        runInContext(code:string,context:any,...args:any[]){
            // Preserve argument evaluation for IIFEs while putting the observation
            // around the original page call, rather than its module compilation.
            const ast=ts.createSourceFile('fixture.js',code,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS),statement=ast.statements[0];
            if(ast.statements.length===1&&statement&&ts.isExpressionStatement(statement)&&ts.isCallExpression(statement.expression)){
                const call=statement.expression,expression=call.expression;
                if(ts.isParenthesizedExpression(expression)&&ts.isFunctionExpression(expression.expression)&&expression.expression.name&&known.has(expression.expression.name.text)){
                    const fn=Reflect.apply(vm.runInContext,vm,[expression.getText(ast),context,...args]);
                    const values=Reflect.apply(vm.runInContext,vm,['['+call.arguments.map(v=>v.getText(ast)).join(',')+']',context,...args]);
                    return Reflect.apply(observe(fn,expression.expression.name.text,context),undefined,values);
                }
            }
            const result=Reflect.apply(vm.runInContext,vm,[code,context,...args]);
            return typeof result==='function'&&known.has(result.name)?observe(result,result.name,context):result;
        }
    };
    const register=(...args:any[])=>{const index=args.length-1-[...args].reverse().findIndex(v=>typeof v==='function'),callback=args[index];const entry:ReplayCase={id:file.pathname.split('/').at(-1)+'#'+cases.length,name:String(args[0]),options:typeof args[1]==='object'?args[1]:{},traces:[],run:t=>owner.run(entry,()=>callback(t))};cases.push(entry)};
    const loadedRequire=(id:string):any=>{
        if(id==='node:test')return register;if(id==='node:assert/strict'&&driver?.assertions)return driver.assertions(require(id));if(id==='node:vm')return observedVm;
        const value=require(id);
        if(id==='jsdom')return {...value,JSDOM:new Proxy(value.JSDOM,{construct(target,args,newTarget){const dom:any=Reflect.construct(target,driver?[args[0],{...args[1],runScripts:'outside-only'}]:args,newTarget);doms.set(dom.window,dom);const original=dom.getInternalVMContext.bind(dom);dom.getInternalVMContext=()=>{const context=original();contexts.set(context,dom.window);contexts.set(dom.window,dom.window);const d=Object.getOwnPropertyDescriptor(context,'fetch');if(d?.writable&&typeof d.value==='function')context.fetch=tapFetch(d.value,context);observeResponseReads(context);return context};return dom;}})};
        // Only these direct-call fixtures use globals rather than a page VM.
        const direct=file.pathname.endsWith('/hotel-page.test.ts')?['hiltonPage','hiltonLoginShape']:file.pathname.endsWith('/ihg-account-page.test.ts')?['ihgAccountPage','ihgAccountDocument']:[];
        if(direct.length&&id.includes('/providers/'))return Object.fromEntries(Object.entries(value).map(([name,fn])=>[name,typeof fn==='function'&&direct.includes(name)?observe(fn,name,globalThis):fn]));
        return value;
    };
    const source=readFileSync(file,'utf8');
    const boundaries:ts.TransformerFactory<ts.SourceFile>=context=>root=>{
        let getter:string|undefined;
        const visit:ts.Visitor=node=>{
            if(driver&&file.pathname.endsWith('/hotel-page.test.ts')&&ts.isCallExpression(node)&&ts.isIdentifier(node.expression)&&node.expression.text==='inspect')return ts.factory.updateCallExpression(node,ts.factory.createCallExpression(ts.factory.createIdentifier('__fixtureFunction'),undefined,[ts.factory.createStringLiteral('inspect'),node.expression]),node.typeArguments,ts.visitNodes(node.arguments,visit) as ts.NodeArray<ts.Expression>);
            if(driver&&file.pathname.endsWith('/hotel-native-account.test.ts')&&ts.isCallExpression(node)&&ts.isIdentifier(node.expression)&&node.expression.text==='inspect')return ts.factory.updateCallExpression(node,ts.factory.createCallExpression(ts.factory.createIdentifier('__fixtureFunction'),undefined,[ts.factory.createStringLiteral('native-inspect'),node.expression]),node.typeArguments,ts.visitNodes(node.arguments,visit) as ts.NodeArray<ts.Expression>);
            if(driver&&file.pathname.endsWith('/hotel-native-account.test.ts')&&ts.isCallExpression(node)&&ts.isIdentifier(node.expression)&&node.expression.text==='environment')return ts.factory.updateCallExpression(node,ts.factory.createCallExpression(ts.factory.createIdentifier('__fixtureFunction'),undefined,[ts.factory.createStringLiteral('native-environment'),node.expression]),node.typeArguments,ts.visitNodes(node.arguments,visit) as ts.NodeArray<ts.Expression>);
            if(file.pathname.endsWith('/hotel-native-account.test.ts')&&ts.isCallExpression(node)&&ts.isIdentifier(node.expression)&&node.expression.text==='config')return ts.factory.updateCallExpression(node,ts.factory.createCallExpression(ts.factory.createIdentifier('__fixtureFunction'),undefined,[ts.factory.createStringLiteral('config'),node.expression]),node.typeArguments,ts.visitNodes(node.arguments,visit) as ts.NodeArray<ts.Expression>);
            if(ts.isGetAccessorDeclaration(node)) {const previous=getter;getter=['cookie','href','origin'].includes(node.name.getText())?node.name.getText():undefined;const updated=ts.visitEachChild(node,visit,context);getter=previous;return updated;}
            // Observe values returned by the original cookie getters, without
            // adding a lookup or changing counts, sequencing or thrown errors.
            if(getter&&ts.isReturnStatement(node)&&node.expression)return ts.factory.updateReturnStatement(node,ts.factory.createCallExpression(ts.factory.createIdentifier('__fixtureReadReturn'),undefined,[ts.factory.createThis(),ts.factory.createStringLiteral(getter),node.expression]));
            if(ts.isMetaProperty(node)&&node.keywordToken===ts.SyntaxKind.ImportKeyword)return ts.factory.createIdentifier('__fixtureImportMeta');if(ts.isPropertyAccessExpression(node)&&ts.isIdentifier(node.expression)&&node.expression.text==='Object'&&node.name.text==='defineProperty')return ts.factory.createIdentifier('__fixtureDefineProperty');return ts.visitEachChild(node,visit,context);
        };return ts.visitNode(root,visit) as ts.SourceFile;
    };
    const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true},transformers:{before:[boundaries]}}).outputText;
    if(bindings?.names.some(name=>!/^[$A-Z_a-z][$\w]*$/.test(name)))throw Error('Invalid explicit fixture binding');
    const module={exports:{}},AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
    const exports=await new AsyncFunction('require','module','exports','__fixtureDefineProperty','__fixtureImportMeta','__fixtureReadReturn','__fixtureFunction',code+(bindings?'\n;return {'+bindings.names.join(',')+'}':''))(loadedRequire,module,module.exports,fixtureDefineProperty,{url:file.href},readReturn,(binding:string,fn:Function)=>(...args:any[])=>{driver?.fixtureInput?.(binding,args);return fixtureInput.run({binding,args:binding==='inspect'?[undefined,args[1]]:plain(args)},()=>Reflect.apply(fn,undefined,args))});
    if(bindings)Object.assign(bindings.into,exports);
    return cases;
}
