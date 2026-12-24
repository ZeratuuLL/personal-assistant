import { hotelAccountStages } from '../../connector/compat/account-stages.js';

/** The value-free steps of IHG's layered reads; only a complete step of this closed grammar is shown. */
export const ihgLayerSteps = ['destination', 'home-configuration', 'points-mode', 'rate-details-close', 'results-cards', 'results-not-rendered', 'room-card', 'rooms-stay-unverified', 'tab', 'view-prices'] as const;
export function ihgErrorDisplay(step:string|undefined):string[]{
 if(step==='ihg-host-timeout')return ['Browser connection: request timed out; search stage unavailable.'];
 if(step==='ihg-host-cancelled')return ['Browser connection: request cancelled; search stage unavailable.'];
 const layer=step?.startsWith('ihg-layer-')?step.slice('ihg-layer-'.length):undefined;
 if(layer!==undefined&&(ihgLayerSteps as readonly string[]).includes(layer))return ['Stage: '+layer];
 if(step==='ihg-account')return ['Stage: account'];
 const stage=step?.startsWith('ihg-account-')?step.slice('ihg-account-'.length):undefined;
 return stage!==undefined&&(hotelAccountStages as readonly string[]).includes(stage)?['Stage: account','Account stage: '+stage]:[];
}
