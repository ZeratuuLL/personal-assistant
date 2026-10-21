import { connectorStepLines,validConnectorStep } from './connector/diagnostics.js';
import { pageStepLines,validPageStep } from './connector/page-budget.js';
import { hiltonAccountErrorDisplay } from './providers/hilton/account-errors.js';
import { ihgErrorDisplay } from './providers/ihg/errors.js';
import { marriottErrorDisplay } from './providers/marriott/errors.js';
import { marriottPublicPriceStages } from './providers/marriott/protocol.js';
import type { HotelSource } from './sources.js';

/** Hilton and Marriott account steps, connector boundary steps and page timeout steps leave the process
 * (command output, stderr, diagnostic JSON) only as complete steps of their closed grammars; any other
 * step with one of those prefixes is dropped. Other steps are unchanged. */
export function validatedStep(step:string|undefined):string|undefined{
 if(step===undefined)return undefined;
 if(step.startsWith('connector'))return validConnectorStep(step)?step:undefined;
 if(step.startsWith('page-'))return validPageStep(step)?step:undefined;
 if(step.startsWith('marriott-account'))return marriottErrorDisplay(step).length?step:undefined;
 if(step.startsWith('hilton-account'))return hiltonAccountErrorDisplay(step).length?step:undefined;
 return step;
}
/** The display lines of a failure step: only a complete step of its closed grammar prints anything. */
export function stepLines(source:HotelSource|undefined,step:string|undefined):string[]{
 const stage=step?.match(/^marriott-public-[a-z-]+:stage=([a-z-]+)$/)?.[1];
 return [
  ...source==='ihg'?ihgErrorDisplay(step):step?.startsWith('marriott-account')?marriottErrorDisplay(step):hiltonAccountErrorDisplay(step),
  ...connectorStepLines(step),...pageStepLines(step),
  ...stage&&(marriottPublicPriceStages as readonly string[]).includes(stage)?['Stage: '+stage]:[],
 ];
}
