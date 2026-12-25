// United's account adapter over generic primitives: the United parts of the former
// extension account page (account-page.ts, united-account-summary.ts and
// unitedAccountMenu). It recognizes United's sign-in and account pages, performs
// United's fixed account clicks, names the credential targets for the shared
// sign-in orchestration (M-account) and proves the account by digest. No input
// value, account identifier or page text leaves this module, except the visible
// texts noted for the sign-in evidence (account/evidence.ts). The account summary's
// number is hashed in the page; the one a password step shows is hashed here, from
// the same read its display is judged by.
import {createHash} from 'node:crypto';
import type {BatchStep,IdentityRequirement,ReadField,ReadRow} from '../../../../browser-extension/src/primitives/wire.js';
import type {AccountMenuDiagnostic,AccountProof,FormShape,PageState} from '../../../../flight-transport/src/account-protocol.js';
import {readEvery,unitedOrigin,UnitedStaleError,type QueryResult,type UnitedTab} from './page.js';
import {flightTrace} from '../../flight-trace.js';
import type {ShownFacts} from '../../account/evidence.js';
import {visitorControl,visitorPage,type VisitorSample} from '../visitor-sample.js';
import {accessBlocked,accessDeniedHeading} from '../../account/site-block.js';
/** r35: which check refused the account switch, as a closed
 * code (counts are element counts only). No page text, identifier or digest is recorded. */
const refused=(cause:string,counts?:Record<string,number>)=>
 flightTrace('sign-in','united-account-switch','point',{source:'united',outcome:'refused',cause,...(counts?{counts}:{})});

const S={
 ciam:'[class*="app-components-Ciam-styles__innerContainer"]',
 user:'input#MPIDEmailField',
 legacyUser:'input#MPNumber',
 password:'input[type="password"]',
 otp:'input[autocomplete="one-time-code"],input[name="otp"]',
 challenge:'iframe[title*="challenge" i]',
 alerts:'[role="alert"],.error-message,[aria-live="assertive"]',
 controls:'button,a,[role="button"]',
 section:'section[class*="app-components-Ciam-Password-styles__container"]',
 display:'[class*="app-components-Ciam-MPDisplay-styles__mpSwitch"]',
 fields:'input,select,textarea',
 submits:'button,input[type="submit"]',
 switchAccount:'button#switch-account-button',
 summaryRoot:'[class*="app-components-MyUnited-AccountSummaryDetails-AccountSummary-accountSummary__accountSummaryContainer--"]',
 summaryHeading:'[class*="app-components-MyUnited-AccountSummaryDetails-AccountSummary-accountSummary__accountNumberHeading--"]',
 summaryNumber:'[class*="app-components-MyUnited-AccountSummaryDetails-AccountSummary-accountSummary__mpNumber--"]',
 menu:'header button,header [role="button"],nav button,nav [role="button"],[role="banner"] button,[role="navigation"] button',
} as const;
const clean=(s:string|null|undefined)=>(s??'').replace(/\s+/g,' ').trim();
const attr=(row:ReadRow,name:string)=>row.attributes?.find(a=>a.name===name)?.value??null;
const shown=(rows:readonly ReadRow[])=>rows.filter(r=>r.visible===true);
const submitLabel=/^(?:sign in|log in|continue)$/i;
const label=(r:ReadRow)=>r.tag==='input'?String(r.props?.value??''):clean(r.text);

const autofilled=':is(:autofill,:-webkit-autofill)';
/** The password field while pressing the account switch cannot send a password, by CSS states alone: the
 * extension reads nothing about a password's value. Either its placeholder shows, which a browser does only
 * for an empty field, or the browser itself refuses to send the form: the field is required and invalid, and
 * neither the form nor the switch turns that check off. The second does not say the field is empty. A field
 * Chrome filled in by itself never counts, even while Chrome still withholds its value from the page. */
export const passwordNotSendable=[`${S.password}:placeholder-shown`,
 `form:not([novalidate]):has(${S.switchAccount}):not(:has(${S.switchAccount}[formnovalidate])) ${S.password}[required]:invalid`].map(css=>`${css}:not(${autofilled})`).join(',');
/** Why United's account switch cannot be pressed, or null when it can. The live one (c-cf71c041ff856ad0) is
 * of type `submit` inside the sign-in form, so whatever its type it is pressed only together with
 * the proof that no password can be sent (`pressSwitch`). */
export function switchRefusal(b:{text:string;type:unknown;disabled:boolean;inSignInForm:boolean;inAnyForm:boolean;besideSignInForm:boolean}):string|null{
 if(b.disabled)return 'switch-disabled';
 if(!/^switch accounts?$/i.test(b.text))return 'switch-label';
 if(b.type!=='button'&&b.type!=='submit')return 'switch-not-button';
 return b.inSignInForm||!b.inAnyForm&&b.besideSignInForm?null:'switch-placement';
}
/** The one press of the account switch, and nothing else: the page checks the button and the
 * password field and clicks in one go, so nothing can be filled in between. */
export const pressSwitch=(button:string,form:string):BatchStep[]=>[
 {op:'find',root:button,path:[{closest:S.switchAccount}],into:'switch'},
 {op:'expect',reg:'switch',label:'switch-changed',count:1,visible:true,prop:{name:'disabled',equals:false}},
 {op:'find',root:form,path:[{css:S.password}],into:'password'},{op:'expect',reg:'password',label:'password-count',count:1},
 {op:'find',root:form,path:[{css:passwordNotSendable}],into:'safe'},{op:'expect',reg:'safe',label:'password-could-be-sent',count:1},
 {op:'act',reg:'switch',action:{kind:'click'}},
];

/** Whether a number field is empty: the page compares its value with the empty text and answers yes or no.
 * A field Chrome filled in by itself is refused first, since its value may still be withheld. */
export const numberEmptySteps=(css:string,form:string):BatchStep[]=>[
 {op:'find',root:form,path:[{css}],into:'number'},{op:'expect',reg:'number',label:'number-count',count:1},
 {op:'find',root:form,path:[{css:`${css}:not(${autofilled})`}],into:'typed'},{op:'expect',reg:'typed',label:'number-autofilled',count:1},
 {op:'expect',reg:'typed',label:'number-not-empty',prop:{name:'value',equals:''}},
];

/** Whether a text of the account display could be an account number or a part of one: any digit of any
 * script, or a masking character. Strict on purpose: a year or a count refuses too, a plain word
 * ("MileagePlus") does not. */
const couldBeNumber=(text:string):boolean=>/[\p{Nd}\p{No}\p{Nl}*•●∙⦁﹡∗＊]|x{3}|\.{4}|…/iu.test(text);
/** The kind of text one part of the account display shows, never the text itself. */
export function displayTextKind(text:string):'empty'|'number'|'masked'|'words'|'words-and-number'{
 if(!text)return 'empty';
 if(/[*•●∙⦁﹡∗＊…]|x{3}|\.{4}/i.test(text))return 'masked';
 if(/^[a-z0-9]{8,11}$/i.test(text)&&/\d/.test(text))return 'number';
 return couldBeNumber(text)?'words-and-number':'words';
}
const leaf=':not(:has(*))';
/** The account display as one read saw it: the display itself, every element in it, and the nodes that
 * hold no other element. */
export interface DisplayRead {display:ReadRow;inner:readonly ReadRow[];leaves:ReadonlySet<string>}
/** The display's elements that hold no other element: the ones a text can be judged by. */
const parts=({display,inner,leaves}:DisplayRead):ReadRow[]=>inner.length?inner.filter(r=>leaves.has(r.node!)):[display];
/** How many characters of a text could belong to a number or its mask. */
const numberMarks=(text:string):number=>(text.match(/[\p{Nd}\p{No}\p{Nl}*•●∙⦁﹡∗＊…]|x{3,}|\.{4,}/giu)??[]).join('').length;
/** Whether an element holding others has text of its own that could be a number: the whole display then
 * has more such characters than its parts. */
const numberOutsideParts=(read:DisplayRead):boolean=>
 numberMarks(clean(read.display.text))!==parts(read).reduce((sum,r)=>sum+numberMarks(clean(r.text)),0);
/** Whether the account display shows the saved account's full number, or why it proves nothing. Exactly
 * one visible part may carry the number, and nothing else may show what could be one. */
export function shownNumber(read:DisplayRead,proof:AccountProof):'saved'|'number-repeated'|'number-differs'|'number-unreadable'|'number-beside'{
 const seen=shown(parts(read)).map(r=>({node:r.node!,text:clean(r.text)})),shaped=seen.filter(p=>/^[a-z0-9]{8,11}$/i.test(p.text));
 const matched=shaped.filter(p=>equalDigest(createHash('sha256').update(`${proof.salt}\0${p.text}`).digest('hex'),proof.identityDigest));
 if(matched.length!==1)return matched.length?'number-repeated':shaped.length?'number-differs':'number-unreadable';
 return numberOutsideParts(read)||seen.some(p=>p.node!==matched[0]!.node&&couldBeNumber(p.text))?'number-beside':'saved';
}

/** The node handles of United's current sign-in step; the shared orchestration
 * prepares them for credential entry (g0-contract.md section 6). */
export interface UnitedCredentialTargets {state:'identifier'|'password'|'credentials';username?:string;password?:string;submit:string}
interface FormView {node:string;visible:boolean;action:string|null;target:string|null;ariaLabel:string|null;inputs:ReadRow[];passwords:ReadRow[];newPassword:number;submits:ReadRow[];required:ReadRow[]}
interface View {state:PageState;blocked?:true;hasTarget?:true;form?:FormView;user?:ReadRow;password?:ReadRow;legacyUser?:ReadRow;container?:ReadRow;logout:ReadRow[];signIn:ReadRow[]}

/** Why a password step proves no account (`shownAccount`). */
export type AccountRefusal=Exclude<ReturnType<typeof shownNumber>,'saved'>|'account-unbound'|'switch-without-display'|'display-repeated'|'display-incomplete';

export class UnitedAccountPage {
 /** The visible texts the last recognition read, for the sign-in evidence (account/evidence.ts). */
 shown:{alerts:string[];headings:string[];buttons:string[]}={alerts:[],headings:[],buttons:[]};
 /** Why the last recognition did not know the page, in fixed words. */
 why:string|undefined;
 constructor(private readonly tab:UnitedTab){}

 private async onUnited():Promise<URL|null>{const at=await this.tab.location();return at&&at.origin===unitedOrigin?at:null;}

 private async forms():Promise<FormView[]>{
  const [forms]=await this.tab.query([{css:'form',fields:['node','visible','attributes'],attributes:['action','target','aria-label'],limit:16}]);
  const nodes=forms!.rows;
  const inner=await this.tab.query(nodes.flatMap(f=>[
   {root:f.node!,css:`${S.user},${S.legacyUser},${S.password}`,fields:['node']},
   {root:f.node!,css:S.password,fields:['node','visible']},
   {root:f.node!,css:'input[autocomplete="new-password"]',fields:['node']},
   {root:f.node!,css:S.submits,fields:['node','tag','text','visible','props','attributes'],props:['disabled','value','type'],attributes:['aria-disabled']},
   {root:f.node!,css:'input[required]',fields:['visible','props'],props:['valid']},
  ]));
  return nodes.map((f,i)=>({node:f.node!,visible:f.visible===true,action:attr(f,'action'),target:attr(f,'target'),ariaLabel:attr(f,'aria-label'),
   inputs:inner[i*5]!.rows,passwords:inner[i*5+1]!.rows,newPassword:inner[i*5+2]!.count,submits:inner[i*5+3]!.rows,required:inner[i*5+4]!.rows}));
 }

 /** `before` with the sign-in container's own alerts first (the page keeps a screen-sharing dialog marked
  * as an alert), its headings, and its buttons in place of the whole page's. For the evidence only:
  * read apart from recognition, which it can neither fail nor change. */
 async signInTexts(before:ShownFacts):Promise<ShownFacts>{
  const [headings,buttons,alerts]=await this.tab.query([
   {css:`${S.ciam} h2,${S.ciam} h3`,fields:['text','visible']},{css:`${S.ciam} button`,fields:['tag','text','visible','props'],props:['disabled','value']},
   {css:S.alerts.split(',').map(s=>`${S.ciam} ${s}`).join(','),fields:['text','visible']},
  ]) as QueryResult[] as [QueryResult,QueryResult,QueryResult];
  const texts=(rows:readonly ReadRow[])=>shown(rows).map(r=>clean(r.text)),own=shown(buttons.rows).map(r=>label(r)+(r.props?.disabled===true?' (disabled)':''));
  return {alerts:[...texts(alerts.rows),...before.alerts??[]],headings:[...before.headings??[],...texts(headings.rows)],buttons:own.length?own:before.buttons};
 }

 /** United's page state, as the former page function classified it. `nodes`
  * also returns the handles of controls the next action may click. */
 private async view(nodes=false):Promise<View>{
  const unknown:View={state:'unknown',logout:[],signIn:[]};this.why='its address is not on united';
  const at=await this.onUnited();if(!at)return unknown;
  this.why=undefined;
  const [otp,alerts,challenge,users,passwords,allPasswords,legacy,containers,headings]=await this.tab.query([
   {css:S.otp,fields:['visible']},{css:S.alerts,fields:['text','visible']},{css:S.challenge,fields:['visible']},
   {css:S.user,fields:['node','visible','props'],props:['disabled','readOnly']},
   {css:`${S.ciam} ${S.password}:not([autocomplete="new-password"])`,fields:['node','visible','props'],props:['disabled','readOnly']},
   {css:S.password,fields:['visible']},
   {css:S.legacyUser,fields:['node','visible','props','attributes'],props:['disabled','readOnly','type'],attributes:['autocomplete','required','maxlength']},
   {css:S.ciam,fields:['node','visible']},
   {css:'h1',fields:['text','visible']},
  ]) as QueryResult[] as [QueryResult,QueryResult,QueryResult,QueryResult,QueryResult,QueryResult,QueryResult,QueryResult,QueryResult];
  const texts=(rows:readonly ReadRow[])=>shown(rows).map(r=>clean(r.text));
  this.shown={alerts:texts(alerts.rows),headings:texts(headings.rows),buttons:[]};
  const alertText=shown(alerts.rows).map(r=>clean(r.text)).join(' ').slice(0,8000);
  const verification=shown(challenge.rows).length>0||/(?:enter|send).{0,30}(?:verification|security|one.time) code|verify (?:it.s|your identity)|complete the captcha/i.test(alertText);
  // The standard site block page (account/site-block.ts): its own failure, never the person's.
  // Positive verification evidence wins over the heading: that page stays with the person (r35 review).
  if(!shown(otp.rows).length&&!verification&&accessDeniedHeading(shown(headings.rows)))return {...unknown,blocked:true};
  // An incorrect OTP remains an interactive verification step: the human can correct it.
  if(shown(otp.rows).length)return {...unknown,state:'verification-required'};
  if(/incorrect|invalid (?:password|credentials)|password.{0,20}incorrect|account.{0,20}locked/i.test(alertText))return {...unknown,state:'credential-rejected'};
  if(/something went wrong|try again later|temporarily unavailable|unable to sign in/i.test(alertText))return {...unknown,state:'site-error'};
  if(verification)return {...unknown,state:'verification-required'};
  const controls=shown(await readEvery(this.tab,S.controls,nodes?['node','text','visible','tag','attributes']:['text','visible','tag'],200,nodes?['href']:undefined));
  this.shown.buttons=controls.filter(c=>c.tag==='button').map(label);
  const logout=controls.filter(c=>/^(?:sign out|log out)$/i.test(clean(c.text))),signIn=controls.filter(c=>/^(?:sign in|log in)$/i.test(clean(c.text)));
  const base={logout,signIn};
  const no=(why:string):View=>{this.why=why;return {...unknown,...base,hasTarget:true};};
  const username=shown(users.rows),visiblePasswords=shown(passwords.rows);
  if(username.length>1||visiblePasswords.length>1||shown(allPasswords.rows).length!==visiblePasswords.length)return no('it has several number or password fields');
  const legacyUsers=shown(legacy.rows);
  if(legacyUsers.length>1||legacyUsers.length&&username.length)return no('it has two kinds of number field');
  const password=visiblePasswords[0],legacyUser=legacyUsers[0],user=username[0]??legacyUser;
  if(password&&username.length)return no('it has an email or number field beside a password field');
  if(password?.props?.disabled===true||password?.props?.readOnly===true||user?.props?.disabled===true||user?.props?.readOnly===true)return no('its field is disabled or read only');
  const target=password??user;
  if(!target){if(logout.length!==1)this.why='it has no number or password field';return {...base,state:logout.length===1?'signed-in':'unknown'};}
  // The United password contract must stay inside its observed CIAM component.
  const ciam=shown(containers.rows);
  const inside=await this.tab.query(containers.rows.map(c=>({root:c.node!,css:`${S.user},${S.legacyUser},${S.password}`,fields:['node']})));
  if(!inside.some(r=>r.rows.some(x=>x.node===target.node)))return no('its field is outside the sign in container');
  const forms=await this.forms();
  const formOf=(node:string)=>forms.find(f=>f.inputs.some(i=>i.node===node));
  const form=formOf(target.node!);
  if(!form||!form.visible||!sameOrigin(form.action,at)||form.target&&form.target!=='_self')return no('its form is missing hidden or leads elsewhere');
  if(password&&user&&formOf(password.node!)!==formOf(user.node!))return no('its fields are in different forms');
  if(form.newPassword||/create (?:an )?account|reset password|change password/i.test(form.ariaLabel??''))return no('its form creates or resets an account');
  const submits=shown(form.submits).filter(s=>s.props?.disabled!==true&&submitLabel.test(label(s)));
  if(submits.length!==1)return no('it has no single usable sign in button');
  // The legacy combined form is a distinct public CIAM component. Never treat
  // MPNumber alone as the modern identifier step or adopt a remembered identity.
  if(legacyUser){
   const container=ciam[0];
   const [sections,containerForms,fields]=container?await this.tab.query([
    {root:container.node!,css:S.section,fields:['node','visible']},
    {root:container.node!,css:'form',fields:['visible']},
    {root:container.node!,css:S.fields,fields:['node','visible','tag','props','attributes'],props:['type'],attributes:['name']},
   ]):[];
   const section=sections?shown(sections.rows)[0]:undefined;
   const [direct,displays]=section?await this.tab.query([{root:section.node!,css:':scope > form',fields:['node']},{root:section.node!,css:S.display,fields:['visible']}]):[];
   if(!password||ciam.length!==1||!sections||shown(sections.rows).length!==1||!direct?.rows.some(r=>r.node===form.node)||
      !form.inputs.some(i=>i.node===legacyUser.node)||!form.inputs.some(i=>i.node===password.node)||legacyUser.props?.type!=='text'||
      attr(legacyUser,'autocomplete')!=='username'||attr(legacyUser,'required')===null||attr(legacyUser,'maxlength')!=='11'||
      shown(containerForms!.rows).length!==1||shown(displays!.rows).length)return no('its combined form differs from the known one');
   if(shown(fields!.rows).some(e=>e.node!==legacyUser.node&&e.node!==password.node&&!allowedField(e)))return no('its combined form has an unknown extra field');
  }
  return {...base,state:legacyUser?'credentials':password?'password':'identifier',form,...(user?{user}:{}),...(password?{password}:{}),...(legacyUser?{legacyUser}:{}),...(ciam.length===1?{container:ciam[0]!}:{})};
 }

 /** The one account-state sample of a signed-out search (visitor-sample.ts): the page state once,
  * a block page as `blocked` (never thrown), and every control's label class, shown or hidden. */
 async visitorSample():Promise<VisitorSample>{
  const view=await this.view();
  const state=await this.tab.grant.call('tab.state',{tab:this.tab.tab});
  const controls=await readEvery(this.tab,S.controls,['text','visible'],200);
  return {page:visitorPage(view.state,view.blocked===true),complete:state.status==='complete'&&!state.pending,controls:controls.map(c=>visitorControl(clean(c.text),c.visible===true))};
 }

 /** A site block page throws `access-blocked` (account/site-block.ts). */
 async inspect():Promise<PageState>{const view=await this.view();if(view.blocked)throw accessBlocked();return view.state;}

 async openLogin():Promise<PageState>{
  const view=await this.view(true);
  if(['verification-required','credential-rejected','site-error'].includes(view.state))return view.state;
  if(view.hasTarget||view.form)return 'unknown';
  if(view.signIn.length!==1)return 'unknown';
  return await this.tab.click(view.signIn[0]!.node!,'sign-in')?'submitted':'unknown';
 }

 async signOut():Promise<PageState>{
  const view=await this.view(true);
  if(['verification-required','credential-rejected','site-error'].includes(view.state))return view.state;
  if(view.logout.length!==1)return 'unknown';
  const control=view.logout[0]!;
  if(control.tag==='a'&&!sameOrigin(attr(control,'href'),new URL(unitedOrigin)))return 'unknown';
  return await this.tab.click(control.node!,'sign-in')?'submitted':'unknown';
 }

 /** Diagnostic-only menu action. A greeting or Sign out is never identity proof. */
 async openAccountMenu():Promise<AccountMenuDiagnostic>{
  const at=await this.onUnited();
  if(!at||!['/en/us/','/en/us/myunited','/en/us/myunited/'].includes(at.pathname))return 'scope-refused';
  const [forms,menus]=await this.tab.query([{css:`${S.user},${S.password}`,fields:['visible']},{css:S.menu,fields:['node','text','visible','props','attributes'],props:['disabled'],attributes:['aria-label','aria-disabled','aria-expanded']}]);
  if(shown(forms!.rows).length)return 'form-present';
  const controls=shown(menus!.rows).filter(e=>/^(hi|hello|welcome)\b/i.test(attr(e,'aria-label')??clean(e.text)));
  if(!controls.length)return 'no-greeting';if(controls.length!==1)return 'ambiguous';
  const button=controls[0]!;
  if(button.props?.disabled===true||attr(button,'aria-disabled')==='true')return 'scope-refused';
  const signOut=shown(await readEvery(this.tab,S.controls,['text','visible'],200)).some(e=>/^(?:sign out|log out)$/i.test(clean(e.text)));
  if(attr(button,'aria-expanded')==='true'||signOut)return 'already-open';
  return await this.tab.click(button.node!,'sign-in')?'menu-opened':'scope-refused';
 }

 /** Sign out directly, else through the account menu once. */
 async signOutWithMenu(wait:()=>Promise<void>):Promise<PageState>{
  const direct=await this.signOut();
  if(direct!=='unknown')return direct;
  if(await this.openAccountMenu()!=='menu-opened')return 'unknown';
  await wait();
  return this.signOut();
 }

 /** Switches away from a remembered account on the password step. Returns
  * `password` for a recognized form without a usable switch control. */
 async selectAccount():Promise<PageState>{
  const view=await this.view();
  // Without a sign-in step the page state itself is the answer, as before.
  if(!view.form){refused('no-form');return view.hasTarget?'unknown':view.state;}
  if(view.state!=='password'||view.user||!view.container){refused(view.state!=='password'?'not-password-step':view.user?'identifier-shown':'no-container');return 'unknown';}
  const [switches,sections,containerForms,fields]=await this.tab.query([
   {css:S.switchAccount,fields:['node','text','visible','props','attributes'],props:['disabled','type'],attributes:['aria-disabled']},
   {root:view.container.node!,css:S.section,fields:['node','visible']},
   {root:view.container.node!,css:'form',fields:['node','visible']},
   {root:view.container.node!,css:S.fields,fields:['node','visible','tag','props','attributes'],props:['type'],attributes:['name']},
  ]) as QueryResult[] as [QueryResult,QueryResult,QueryResult,QueryResult];
  if(!containerForms.rows.some(f=>f.node===view.form!.node)){refused('form-outside-container');return 'unknown';}
  const visibleSwitches=shown(switches.rows),button=visibleSwitches[0];
  const switchCounts={switches:switches.rows.length,visible:visibleSwitches.length,sections:shown(sections.rows).length};
  if(visibleSwitches.length!==1||!button){refused('switch-count',switchCounts);return 'password';}
  const [inForm,ancestorForm]=await this.tab.query([{root:view.form.node,css:S.switchAccount,fields:['node']},{css:`form ${S.switchAccount}`,fields:['node']}]);
  const section=shown(sections.rows);
  const [sectionForms,displays]=section.length===1?await this.tab.query([{root:section[0]!.node!,css:'form',fields:['node']},{root:section[0]!.node!,css:S.display,fields:['node','visible']}]):[];
  const displayNodes=displays?shown(displays.rows):[];
  const [displayHas]=displayNodes.length===1?await this.tab.query([{root:displayNodes[0]!.node!,css:S.switchAccount,fields:['node']}]):[];
  const cause=switchRefusal({text:clean(button.text),type:button.props?.type,disabled:button.props?.disabled===true||attr(button,'aria-disabled')==='true',
   inSignInForm:inForm!.rows.some(r=>r.node===button.node),inAnyForm:ancestorForm!.rows.some(r=>r.node===button.node),
   besideSignInForm:!!sectionForms?.rows.some(r=>r.node===view.form!.node)&&!!displayHas?.rows.some(r=>r.node===button.node)&&shown(containerForms.rows).length===1&&
    shown(fields.rows).every(e=>e.node===view.password?.node||allowedField(e))});
  const counts={...switchCounts,...await this.passwordFacts(view.form.node)};
  if(cause){refused(cause,counts);return 'password';}
  const pressed=await this.tab.act(pressSwitch(button.node!,view.form.node),'sign-in');
  if(!pressed.acted){refused(pressed.label??'not-pressed',counts);return 'password';}
  flightTrace('sign-in','united-account-switch','point',{source:'united',outcome:'completed',cause:'pressed',counts});
  return 'submitted';
 }
 /** What `passwordNotSendable` is made of, as counts for the trace, so a refusal names the missing fact. */
 private async passwordFacts(form:string):Promise<Record<string,number>>{
  const facts={passwords:S.password,'placeholder-shown':`${S.password}:placeholder-shown`,required:`${S.password}[required]`,invalid:`${S.password}:invalid`,
   autofilled:`${S.password}${autofilled}`,'form-novalidate':`form[novalidate] ${S.password}`,'switch-formnovalidate':`${S.switchAccount}[formnovalidate]`,'not-sendable':passwordNotSendable};
  const found=await this.tab.query(Object.values(facts).map(css=>({root:form,css,fields:['node']})));
  return Object.fromEntries(Object.keys(facts).map((name,i)=>[name,found[i]!.count]));
 }
 /** After the account switch: whether the ordinary form's number field is there and empty. */
 async numberFieldEmpty():Promise<boolean>{
  const view=await this.view();
  if(!view.form||!view.user)return false;
  const {label}=await this.tab.act(numberEmptySteps(view.user.node===view.legacyUser?.node?S.legacyUser:S.user,view.form.node),'sign-in');
  flightTrace('sign-in','united-number-field','point',{source:'united',outcome:label===null?'completed':'refused',cause:label??'empty'});
  return label===null;
 }

 /** What kind of text each part of the last account display showed when it proved nothing, for the sign-in evidence. */
 structure:string[]=[];
 /** Whose account a password step shows. `none`: no account display. `saved`: the full number of the saved
  * account, the one text of the display that could be a number. Anything else says why the page
  * proves no account; a remembered account shows a masked number, which is never compared. */
 async shownAccount(proof:AccountProof|undefined):Promise<'none'|'saved'|AccountRefusal>{
  this.structure=[];
  const [found,switches]=await this.tab.query([{css:S.display,fields:['node','visible']},{css:S.switchAccount,fields:['visible']}]) as QueryResult[] as [QueryResult,QueryResult];
  const displays=shown(found.rows);
  if(!displays.length)return shown(switches.rows).length?'switch-without-display':'none';
  if(displays.length>1)return 'display-repeated';
  const fields:ReadField[]=['node','tag','visible','text'],node=displays[0]!.node!;
  // One read the page answers in one go, so no text can change within it. The texts are judged here and go nowhere.
  const [own,inner,leaves]=await this.tab.query([{css:S.display,fields},{root:node,css:'*',fields},{root:node,css:leaf,fields:['node']}]) as QueryResult[] as [QueryResult,QueryResult,QueryResult];
  const display=own.rows.find(r=>r.node===node);
  // Past 500 rows the query is split or cut, and a text is cut at 8192 characters.
  if(!display||own.count+inner.count+leaves.count>=500||[display,...inner.rows].some(r=>(r.text??'').length>=8192))return 'display-incomplete';
  const read={display,inner:inner.rows,leaves:new Set(leaves.rows.map(r=>r.node!))},seen=proof?shownNumber(read,proof):'account-unbound';
  if(seen!=='saved')this.structure=[...numberOutsideParts(read)?['display text outside its parts could be a number']:[],
   ...parts(read).filter(r=>clean(r.text)).slice(0,20).map(r=>`display ${r.tag} ${r.visible?'visible':'hidden'} ${displayTextKind(clean(r.text))}`)];
  return seen;
 }

 /** The targets of United's current sign-in step, for credential entry by the shared
  * orchestration. The harness never holds the credential itself. */
 async credentialTargets():Promise<UnitedCredentialTargets|null>{
  const view=await this.view();
  // A form that became a block page keeps the typed `access-blocked` refusal (r35 review).
  if(view.blocked)throw accessBlocked();
  if(!view.form||(view.state!=='identifier'&&view.state!=='password'&&view.state!=='credentials'))return null;
  const submit=shown(view.form.submits).filter(s=>s.props?.disabled!==true&&submitLabel.test(label(s)))[0];
  if(!submit)return null;
  const username=view.user?.node,password=view.password?.node;
  return {state:view.state,...(username?{username}:{}),...(password?{password}:{}),submit:submit.node!};
 }

 /** The visible input fields, for the sign-in evidence: type and purpose in fixed words, never a value. */
 async fieldTexts():Promise<string[]>{
  const [fields]=await this.tab.query([{css:S.fields,fields:['tag','visible','props','attributes'],props:['type'],attributes:['autocomplete','required','id'],limit:40}]);
  const word=(value:unknown,known:readonly string[])=>value===null||value===''?'none':known.includes(String(value))?String(value):'other';
  return shown(fields!.rows).slice(0,12).map(r=>`field type ${word(r.props?.type??null,['text','email','password','tel','checkbox','submit','button','number'])} autocomplete ${
   word(attr(r,'autocomplete'),['username','email','current-password','new-password','on','off'])} ${attr(r,'required')===null?'optional':'required'} ${
   ['MPIDEmailField','MPNumber'].includes(attr(r,'id')??'')?'known number field':'other field'}`);
 }

 async formShape():Promise<FormShape|null>{
  const at=await this.onUnited();if(!at)return null;
  const [containers]=await this.tab.query([{css:S.ciam,fields:['node','visible','text']}]);
  const scope=shown(containers!.rows);if(scope.length!==1)return null;
  const container=scope[0]!;
  const [byIdRows,passwordRows,alertRows]=await this.tab.query([
   {root:container.node!,css:`${S.user},${S.legacyUser}`,fields:['node','visible','attributes'],attributes:['id','autocomplete']},
   {root:container.node!,css:S.password,fields:['node','visible','attributes'],attributes:['autocomplete']},
   {root:container.node!,css:S.alerts,fields:['text','visible']},
  ]) as QueryResult[] as [QueryResult,QueryResult,QueryResult];
  const combined=(await this.view()).state==='credentials';
  const byId=shown(byIdRows.rows),allPassword=shown(passwordRows.rows);
  const target=byId[0]??allPassword[0];
  const forms=await this.forms();
  const form=target?forms.find(f=>f.inputs.some(i=>i.node===target.node)):undefined;
  if(!form||!form.visible)return null;
  const inForm=(r:ReadRow)=>form.inputs.some(i=>i.node===r.node);
  const user=byId.filter(inForm),knownUser=user.filter(e=>attr(e,'id')==='MPIDEmailField'||combined&&attr(e,'autocomplete')==='username');
  const password=allPassword.filter(inForm),knownPassword=password.filter(e=>attr(e,'autocomplete')!=='new-password');
  const controls=shown(form.submits).filter(e=>submitLabel.test(label(e)));
  const invalid=shown(form.required).filter(e=>e.props?.valid===false).length;
  const alerts=shown(alertRows.rows).map(e=>e.text??'').join(' ').slice(0,8000);
  // Known United CIAM errors are not always marked as alerts. Only their finite
  // classification survives; page text is never returned.
  const errorText=(container.text??'').slice(0,8000);
  const providerError:FormShape['providerError']=/incorrect|invalid (?:password|credentials)|account.{0,20}locked/i.test(errorText)?'credential-rejected':
   /something went wrong|try again later|temporarily unavailable|unable to sign in/i.test(errorText)?'site-error':
   /(?:verification|security|one.time) code|verify (?:it.s|your identity)|complete the captcha/i.test(errorText)?'verification':
   /required|please enter|cannot be blank/i.test(alerts)?'required':'none';
  return {
   usernameSelector:user.length>1?'multiple':knownUser.length===1?'matched':user.length===1?'id-only':'absent',
   passwordSelector:password.length>1?'multiple':knownPassword.length===1?'matched':password.length===1?'type-only':'absent',
   submit:controls.length>1?'multiple':controls.length===0?'missing':controls[0]!.props?.disabled===true?'disabled':'ready',
   requiredInvalid:Math.min(8,invalid),providerError,
  };
 }

 /** The MyUnited account summary's account number, as a digest handle. Public
  * MyUnited renders this full number only after its authenticated account
  * request succeeds. The number is hashed in the page and never read here. */
 async summaryIdentity():Promise<UnitedSummaryIdentity|null>{
  const at=await this.onUnited();
  if(!at||!/^\/en\/us\/myunited\/?$/.test(at.pathname))return null;
  const [blocking,roots]=await this.tab.query([
   {css:`${S.ciam},${S.user},input[autocomplete="username"],${S.password},${S.otp}`,fields:['visible']},
   {css:S.summaryRoot,fields:['node','visible']},
  ]) as QueryResult[] as [QueryResult,QueryResult];
  if(shown(blocking.rows).length)return null;
  const root=shown(roots.rows);if(root.length!==1)return null;
  const [headings,numbers]=await this.tab.query([
   {root:root[0]!.node!,css:S.summaryHeading,fields:['tag','visible','text']},
   {root:root[0]!.node!,css:S.summaryNumber,fields:['node','visible']},
  ]) as QueryResult[] as [QueryResult,QueryResult];
  if(headings.count!==1||numbers.count!==1)return null;
  const heading=headings.rows[0]!,number=numbers.rows[0]!;
  if(heading.tag!=='h3'||heading.visible!==true||clean(heading.text)!=='ACCOUNT'||number.visible!==true)return null;
  // The number is the element's only non-empty own text node, in the full-number
  // shape; its label and badge children never contribute. Checked in the page.
  const identity=new UnitedSummaryIdentity(this.tab,root[0]!.node!,number.node!);
  return await identity.digest(randomSalt())?identity:null;
 }
}

/** An account observed on the summary: compared only by in-page digests of the
 * same node, under each proof's own salt. */
export class UnitedSummaryIdentity {
 constructor(private readonly tab:UnitedTab,private readonly root:string,private readonly node:string){}
 async digest(salt:string):Promise<string|null>{
  if(!/^[a-f0-9]{64}$/.test(salt))return null;
  try{
   const read=await this.tab.read(S.summaryNumber,['node'],{root:this.root,digest:{salt,of:'ownText',require:summaryNumberShape}});
   const row=read.rows.length===1?read.rows[0]:undefined;
   return row?.node===this.node&&row.shape==='valid'&&typeof row.digest==='string'?row.digest:null;
  }catch(error){if(error instanceof UnitedStaleError)return null;throw error;}
 }
 async matches(proof:AccountProof):Promise<boolean>{const d=await this.digest(proof.salt);return d!==null&&equalDigest(d,proof.identityDigest);}
 /** The same comparison the browser made for saved proofs. */
 async classify(primary:AccountProof,secondary?:AccountProof):Promise<'match'|'identity-mismatch'|'binding-conflict'>{
  const first=await this.matches(primary);
  if(secondary===undefined)return first?'match':'identity-mismatch';
  const second=await this.matches(secondary);
  return first&&second?'match':first||second?'binding-conflict':'identity-mismatch';
 }
 /** A new proof of this account under a fresh salt. */
 async bind():Promise<AccountProof|null>{
  const salt=randomSalt();
  const identityDigest=await this.digest(salt);
  return identityDigest?{salt,identityDigest}:null;
 }
}

/** The shape of a full MileagePlus number on the summary, checked by the page's `require`. */
const summaryNumberShape:IdentityRequirement={minLength:2,maxLength:32,charset:'alnum'};
const randomSalt=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');
function sameOrigin(raw:string|null,at:URL):boolean{try{return new URL(raw||at.href,at.href).origin===at.origin;}catch{return false;}}
function allowedField(e:ReadRow):boolean{
 return e.tag==='input'&&(e.props?.type==='checkbox'&&attr(e,'name')==='rememberMe'||e.props?.type==='submit'||e.props?.type==='button');
}
function equalDigest(a:string,b:string):boolean{
 if(a.length!==64||b.length!==64)return false;
 let different=0;for(let i=0;i<64;i++)different|=a.charCodeAt(i)^b.charCodeAt(i);
 return different===0;
}
