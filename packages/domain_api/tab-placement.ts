/** Where each source's browser-primitive tabs open: the local choice of tab isolation (plan
 * decision 1, made after D0). The extension implements both placements mechanically; every
 * harness `tab.create` reads its placement here, so the decision is a one-line edit of
 * `defaultPlacement` with no extension change. */
import type {Placement} from '../browser-extension/src/primitives/wire.js';

export const defaultPlacement: Placement = 'inactive-tab';
/** Every source, Marriott included, opens at the default (live C3: Marriott in its own window was a
 * new browser window the user did not expect; Hilton opened in the window in use). */
export const tabPlacement = (_source: string): Placement => defaultPlacement;

/** The sources whose reads are hidden in ordinary calls. The installed extension must be 1.0.5 or later
 * (an older one refuses an emulated `tab.create`): empty this list before going back to an older one. */
const hiddenSources: readonly string[] = ['ihg', 'marriott'];
let everySource = false;
/** This process reads every source hidden (a shadow, hotel-harness/src/shadow.ts). */
export const hideEveryTab = (): void => { everySource = true; };
/** Whether a source's reads keep their tabs hidden: created with Chrome's focus emulation, so the page
 * draws in the background, and never shown. */
export const hiddenTabs = (source: string): boolean => everySource || hiddenSources.includes(source);
