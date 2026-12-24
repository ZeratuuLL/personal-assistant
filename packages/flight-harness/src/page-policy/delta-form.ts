import {deltaFormFields,deltaFormOptions,type DeltaFormAction,type DeltaFormActResult,type DeltaFormOption,type DeltaFormState} from '../providers/delta/form.js';

// Local policy for Delta's booking form. The page reports closed facts and runs
// one revalidated act per call (browser-extension delta-form-steps.ts); these pure
// functions choose that act. The caller observes `state`, asks for the next
// decision, runs at most one act, pauses and repeats within the budget.

// One preparation allowance for the whole form, and the pause between passes.
export const deltaFormBudgetMs=20000;
export const deltaFormPauseMs=150;
// Cash fares on the exact dates, Basic fares shown, no extra-fare-only view and
// no nearby airports.
export const deltaFormOptionTargets:Readonly<Record<DeltaFormOption,boolean>>=Object.freeze({
 shopWithMiles:false,flexibleDate:false,basicFaresField:true,showExtraFareOnly:false,includeNearByAirport:false,
});
// The page clicks Find Flights only when every option already has its target.
export const deltaFormSubmit=():DeltaFormAction=>({step:'submit',options:{...deltaFormOptionTargets}});

export type DeltaFormDecision={kind:'act';command:DeltaFormAction}|{kind:'wait'}|{kind:'provider-error'};
const wait:DeltaFormDecision={kind:'wait'};
const act=(command:DeltaFormAction):DeltaFormDecision=>({kind:'act',command});

export function nextDeltaFormStep(state:DeltaFormState):DeltaFormDecision {
 if(state.form==='provider-error')return {kind:'provider-error'};
 // A form that does not yet match the query may still be rendering. The final
 // diagnostic after the budget names what never became ready.
 if(state.form!=='search')return wait;
 const picker=state.picker,field=deltaFormFields.find(name=>!state.committed[name]);
 if(field){
  if(picker.state==='none')return act({step:'open-picker',field});
  // Another field's picker, an ambiguous input or an airport already picked
  // whose picker has not closed: observe again, never retype or click again.
  if(picker.state!=='open'||picker.field!==field||picker.picked)return wait;
  if(!picker.primed)return act({step:'type-code',field});
  if(!picker.value)return wait;
  // A dropped first input event leaves the picker empty. After one full option
  // wait on this input, replay once per field and search document; a remounted
  // input shares that allowance and any visible option wins over a replay.
  if(picker.awaited&&!picker.options&&!picker.replayed)return act({step:'replay-input',field});
  return act({step:'pick-airport',field});
 }
 if(picker.state!=='none')return wait;
 for(const option of deltaFormOptions){
  const current=state.options[option];
  if(current==='unusable')return wait;
  if((current==='checked')!==deltaFormOptionTargets[option])return act({step:'set-option',option,checked:deltaFormOptionTargets[option]});
 }
 // A meeting or discount code changes the fares searched; never clear it.
 if(state.discount)return wait;
 return act(deltaFormSubmit());
}

// What one act's result means for the caller. Every other result is another pass;
// an injection failure is not a result and must end the form without a retry.
export function deltaFormActOutcome(result:DeltaFormActResult):'submitted'|'provider-error'|'continue' {
 return result==='submitted'||result==='provider-error'?result:'continue';
}
