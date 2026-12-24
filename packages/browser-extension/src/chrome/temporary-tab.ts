import type {ChromeApi, ChromeTab} from './api.js';

type Api = {tabs: Pick<ChromeApi['tabs'], 'get' | 'query' | 'update'> & Partial<Pick<ChromeApi['tabs'], 'onActivated' | 'onRemoved'>>; windows?: Pick<ChromeApi['windows'],'getAll'>};
interface ActivationGuard {check(): void}
type ActivationDispatch =<T>(start: () => Promise<T>) => Promise<T>;
type Lease = {tab:number;window?:number;previous?:number;parent?:Lease;invalid:boolean;released:boolean;owner:TemporaryTabActivation;guard:ActivationGuard;pending:Promise<void>;releasing?:Promise<void>;restoreStarted:boolean};
/** Shared expected handoffs retain the original user tab. Scope ownership still
 * controls every activation; foreign IDs are restoration evidence only. */
class SelectionCoordinator {
    readonly leases=new Map<number,Lease>();
    readonly revisions=new Map<number,number>();
    readonly active=new Map<number,number>();
    private expected?:{window:number;tab:number};
    private tail:Promise<unknown>=Promise.resolve();
    private listening=false;
    constructor(readonly api:Api){}
    listen():void {
        if(this.listening)return;
        if(!this.api.tabs.onActivated||!this.api.tabs.onRemoved)throw Error('activation-unavailable');
        this.api.tabs.onActivated.addListener(({tabId,windowId})=>{
            this.active.set(windowId,tabId);
            if(this.expected?.window===windowId&&this.expected.tab===tabId){this.expected=undefined;return;}
            this.invalidate(windowId);
        });
        this.api.tabs.onRemoved.addListener(id=>{
            for(const lease of this.leases.values())if(lease.tab===id)lease.invalid=true;
        });
        this.listening=true;
    }
    invalidate(window:number):void {
        if(this.expected?.window===window)this.expected=undefined;
        this.revisions.set(window,(this.revisions.get(window)??0)+1);
        for(const lease of this.leases.values())if(lease.window===window)lease.invalid=true;
    }
    surrender(window:number):void {
        // An expected extension handoff ends restoration, not permission to present
        // another prepared tab. Only a real selection change advances its revision.
        for(const lease of this.leases.values())if(lease.window===window)lease.invalid=true;
    }
    queue<T>(work:()=>Promise<T>):Promise<T>{const result=this.tail.then(work);this.tail=result.catch(()=>{});return result;}
    async update(window:number,tab:number,start:()=>Promise<unknown>):Promise<void>{
        this.expected={window,tab};
        const revision=this.revisions.get(window)??0;
        try{await start();if(revision===(this.revisions.get(window)??0))this.active.set(window,tab);}catch(error){this.invalidate(window);throw error;}
    }
    async sameWindow(window:number):Promise<boolean>{
        if(!this.api.windows)return false;
        const windows=await this.api.windows.getAll({windowTypes:['normal']});
        return windows.some(w=>w.id===window&&w.type==='normal'&&w.incognito===false)&&!windows.some(w=>w.focused===true&&w.id!==window);
    }
}
const coordinators=new WeakMap<Api,SelectionCoordinator>();
function coordinator(api:Api):SelectionCoordinator{let value=coordinators.get(api);if(!value)coordinators.set(api,value=new SelectionCoordinator(api));return value;}
/** Guarded tab selection only. Never creates or focuses a window. */
export class TemporaryTabActivation {
    private readonly leases=new Map<number,Lease>();
    private readonly retired=new Set<number>();
    private readonly created=new Map<number,{window:number;revision:number}>();
    private readonly presentations=new Map<number,Promise<void>>();
    private readonly shared:SelectionCoordinator;
    private disposed=false;
    constructor(private readonly api:Api,private readonly owns:(id:number)=>boolean){this.shared=coordinator(api);}
    /** The scope calls this immediately around inactive tab creation. */
    beforeCreate(window:number|undefined):(tab:ChromeTab)=>void {
        if(this.disposed)throw Error('activation-unavailable');
        this.shared.listen();const revision=window===undefined?undefined:this.shared.revisions.get(window)??0;
        return tab=>{if(Number.isSafeInteger(tab.id)&&Number.isSafeInteger(tab.windowId)&&this.owns(tab.id!)&&tab.windowId===window&&revision!==undefined)this.created.set(tab.id!,{window:window!,revision});};
    }
    /** A lifecycle may establish a genuinely new lease only after its previous
     * ownership ended. The supplied guard must prove the new admitted owner. */
    async adopt(id:number,guard:ActivationGuard):Promise<void>{
        guard.check();if(this.disposed||!this.owns(id)||this.leases.has(id)||!this.retired.has(id)&&this.created.has(id))throw Error('activation-unowned');
        this.shared.listen();const revisions=new Map(this.shared.revisions);
        const tab=await this.api.tabs.get(id);guard.check();
        if(!this.owns(id)||!Number.isSafeInteger(tab.windowId)||(revisions.get(tab.windowId!)??0)!==(this.shared.revisions.get(tab.windowId!)??0))throw Error('activation-unavailable');
        this.retired.delete(id);this.presentations.delete(id);this.created.set(id,{window:tab.windowId!,revision:this.shared.revisions.get(tab.windowId!)??0});
    }
    private permitted(lease:Lease):boolean{return !lease.invalid&&!lease.released&&this.owns(lease.tab);}
    activate(id:number,guard:ActivationGuard,dispatch:ActivationDispatch=start=>start()):Promise<void>{
        if(this.disposed||!this.owns(id)||this.retired.has(id))return Promise.reject(Error('activation-unowned'));
        const prior=this.leases.get(id);if(prior)return prior.pending;
        this.shared.listen();
        const lease:Lease={tab:id,invalid:false,released:false,owner:this,guard,restoreStarted:false,pending:Promise.resolve()};
        this.leases.set(id,lease);this.shared.leases.set(id,lease);
        lease.pending=this.shared.queue(async()=>{
            guard.check();const tab=await this.api.tabs.get(id);guard.check();
            if(!Number.isSafeInteger(tab.windowId)||!this.owns(id))throw Error('activation-unowned');lease.window=tab.windowId!;
            const revision=this.shared.revisions.get(lease.window)??0,created=this.created.get(id);
            if(created&&(created.window!==lease.window||created.revision!==revision)){lease.invalid=true;return;}
            const tabs=await this.api.tabs.query({windowId:lease.window});guard.check();
            const sameWindow=await this.shared.sameWindow(lease.window);guard.check();
            if(!sameWindow)this.shared.invalidate(lease.window);
            if(!sameWindow||lease.invalid||revision!==(this.shared.revisions.get(lease.window)??0)){lease.invalid=true;return;}
            const active=tabs.filter(t=>t.active&&Number.isSafeInteger(t.id));if(active.length!==1){lease.invalid=true;return;}
            this.shared.active.set(lease.window,active[0]!.id!);if(active[0]!.id===id)return;
            lease.previous=active[0]!.id;const parent=this.shared.leases.get(lease.previous!);if(parent&&parent.owner.permitted(parent))lease.parent=parent;
            await dispatch(()=>{guard.check();if(!this.permitted(lease)||revision!==(this.shared.revisions.get(lease.window!)??0))return Promise.resolve();return this.shared.update(lease.window!,id,()=>this.api.tabs.update(id,{active:true}));});guard.check();
        });
        void lease.pending.catch(()=>{});return lease.pending;
    }
    /** Released ancestors stay reachable from descendants, preserving original U. */
    release(id:number,guard:ActivationGuard,surrender=false,dispatch:ActivationDispatch=start=>start()):Promise<void>{
        const lease=this.leases.get(id);if(!lease)return Promise.resolve();
        if(surrender){lease.invalid=true;if(lease.window!==undefined)this.shared.surrender(lease.window);}
        if(lease.releasing)return lease.releasing;
        const retire=()=>{lease.released=true;this.retired.add(id);this.leases.delete(id);this.shared.leases.delete(id);this.created.delete(id);};
        lease.releasing=(async()=>{
            await lease.pending.catch(()=>{});
            await this.shared.queue(async()=>{
                guard.check();
                if(!lease.invalid&&lease.previous!==undefined&&!lease.restoreStarted){
                    const revision=this.shared.revisions.get(lease.window!)??0;
                    let previous=lease.previous,parent=lease.parent;
                    while(parent){
                        let usable=parent.owner.permitted(parent)&&!parent.releasing;
                        try{if(usable)parent.guard.check();}catch{usable=false;}
                        if(usable){previous=parent.tab;break;}
                        previous=parent.previous!;parent=parent.parent;
                    }
                    const [owned,target,sameWindow]=await Promise.all([this.api.tabs.get(id).catch(()=>undefined),previous===undefined?undefined:this.api.tabs.get(previous).catch(()=>undefined),this.shared.sameWindow(lease.window!)]);guard.check();
                    if(!sameWindow)this.shared.invalidate(lease.window!);
                    if(!lease.invalid&&sameWindow&&revision===(this.shared.revisions.get(lease.window!)??0)&&this.owns(id)&&owned?.active===true&&owned.windowId===lease.window&&target?.windowId===lease.window){
                        let restoration:Promise<void>|undefined;
                        try {
                            await dispatch(()=>{guard.check();if(parent){try{parent.guard.check();}catch{return Promise.resolve();}if(!parent.owner.permitted(parent)||parent.releasing)return Promise.resolve();}if(lease.invalid||!this.owns(id)||revision!==(this.shared.revisions.get(lease.window!)??0))return Promise.resolve();lease.restoreStarted=true;restoration=this.shared.update(lease.window!,previous,()=>this.api.tabs.update(previous,{active:true}));return restoration;});
                        } catch(error) {
                            // A bounded dispatcher may fail before Chrome answers. Keep the
                            // lease until that raw work settles; never replay the restoration.
                            if(restoration){await restoration.catch(()=>{});retire();}
                            throw error;
                        }
                    }
                }
                retire();
            });
        })();
        void lease.releasing.catch(()=>{if(!lease.restoreStarted)lease.releasing=undefined;});return lease.releasing;
    }
    /** First presentation is guarded; every later wait merely observes. */
    present(id:number,guard:ActivationGuard,dispatch:ActivationDispatch=start=>start()):Promise<void>{
        const prior=this.presentations.get(id);if(prior)return prior;
        // Publish the once-only promise before any guard or browser callback can reenter.
        const pending=Promise.resolve().then(async()=>{
            const rendering=this.leases.get(id);
            if(rendering){
                await rendering.pending;
                guard.check();
                const created=this.created.get(id);
                const unchanged=()=>!this.disposed&&!this.retired.has(id)&&this.owns(id)&&
                    this.leases.get(id)===rendering&&this.shared.leases.get(id)===rendering&&
                    !rendering.released&&!rendering.releasing&&!rendering.restoreStarted&&
                    !!created&&this.created.get(id)===created&&rendering.window===created.window&&
                    created.revision===(this.shared.revisions.get(created.window)??0);
                if(!unchanged())throw Error('activation-unavailable');
                if(!this.valid(id)){
                    // Only a completed rendering selection can hand off again. No new
                    // creation evidence, user revision or ownership is manufactured.
                    if(rendering.previous===undefined)throw Error('activation-unavailable');
                    const tab=await this.api.tabs.get(id);guard.check();
                    if(!unchanged()||tab.id!==id||tab.windowId!==created!.window)throw Error('activation-unavailable');
                    rendering.invalid=true;rendering.released=true;
                    this.leases.delete(id);this.shared.leases.delete(id);
                }
            }
            await this.activate(id,guard,dispatch);guard.check();if(!this.valid(id))throw Error('activation-unavailable');await this.release(id,guard,true,dispatch);
        });
        this.presentations.set(id,pending);void pending.catch(()=>{});return pending;
    }
    valid(id:number):boolean{const lease=this.leases.get(id);return !!lease&&this.permitted(lease)&&!lease.releasing&&this.shared.active.get(lease.window!)===id;}
    dispose():void{this.disposed=true;for(const lease of this.leases.values()){lease.invalid=true;this.shared.leases.delete(lease.tab);}this.leases.clear();this.created.clear();this.presentations.clear();}
}
