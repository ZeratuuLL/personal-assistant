import type {ChromeApi, ChromeWindow} from './api.js';

type Api = {windows: Pick<ChromeApi['windows'], 'getAll' | 'getLastFocused'>; tabs: Pick<ChromeApi['tabs'], 'query'>};
/** Every verified non-incognito normal window is eligible, including a previous fallback. */
export async function browsingWindow(api:Api,_automationOwns:(id:number)=>boolean,check:()=>void):Promise<ChromeWindow|undefined>{
    const read=async()=>{
        check();const windows=await api.windows.getAll({windowTypes:['normal']});check();
        if(windows.some(w=>w.type==='normal'&&typeof w.incognito!=='boolean'))throw Error('window-metadata-unavailable');
        return windows.filter(w=>w.type==='normal'&&w.incognito===false&&Number.isSafeInteger(w.id));
    };
    const eligible=await read();let selected=eligible.find(w=>w.focused===true);
    if(!selected&&eligible.length){const last=await api.windows.getLastFocused({windowTypes:['normal']});check();selected=eligible.find(w=>w.id===last.id)??eligible[0];}
    // Re-read both membership and focus after awaited metadata. Never fall back to
    // a vanished normal window. The shared creation queue handles an empty result.
    const current=await read();if(!current.length)return undefined;if(!selected){if(current.length)throw Error('window-changed');return undefined;}
    const focused=current.find(w=>w.focused===true);if(focused)return focused;
    const validated=current.find(w=>w.id===selected.id);if(!validated)throw Error('window-changed');return validated;
}
/** The existing window for a primitive `inactive-tab`: the focused normal non-incognito window,
 * else the first such window Chrome lists. A window a source lane owns (`owned`) is never chosen,
 * so one source's tab never keeps another source's own window open. Metadata only: no window or
 * tab is changed. */
export async function inactiveTabWindow(api: {windows: Pick<ChromeApi['windows'], 'getAll'>}, owned: (id: number) => boolean): Promise<number | undefined> {
    const windows = (await api.windows.getAll({windowTypes: ['normal']}))
        .filter(w => w.type === 'normal' && w.incognito !== true && Number.isSafeInteger(w.id) && !owned(w.id!));
    return (windows.find(w => w.focused === true) ?? windows[0])?.id;
}
