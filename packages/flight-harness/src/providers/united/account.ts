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
import type {IdentityRequirement,ReadRow} from '../../../../browser-extension/src/primitives/wire.js';
import type {AccountMenuDiagnostic,AccountProof,FormShape,PageState} from '../../../../flight-transport/src/account-protocol.js';
import {readEvery,unitedOrigin,UnitedStaleError,type QueryResult,type UnitedTab} from './page.js';
import type {ShownFacts} from '../../account/evidence.js';
import {visitorControl,visitorPage,type VisitorSample} from '../visitor-sample.js';
import type {ShownAccount} from '../../account/sign-in.js';
import {accessBlocked,accessDeniedHeading} from '../../account/site-block.js';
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

const masked=/[*•●∙⦁﹡∗＊…]|x{3}|\.{4}/i;
/** The kind of text one part of the account display shows, never the text itself. */
export function displayTextKind(text:string):'empty'|'number'|'masked'|'words'|'words-and-number'{
 if(!text)return 'empty';
 if(masked.test(text))return 'masked';
 if(/^[a-z0-9]{8,11}$/i.test(text)&&/\d/.test(text))return 'number';
 return /\p{N}/u.test(text)?'words-and-number':'words';
}
/** The words of a text that have the shape of a full account number: 8 to 11 letters and digits with at
 * least one digit, whatever stands around them. Two or more masking characters in a row, or `XXX`, belong
 * to the number they touch, so what a mask leaves visible is never a full one. */
const fullNumbers=(text:string):string[]=>{
 const mask='*•●∙⦁﹡∗＊…';
 return text.replace(new RegExp(`(?<![${mask}])[${mask}](?![${mask}])`,'gu'),' ').split(new RegExp(`[^\\p{L}\\p{N}${mask}]+`,'u'))
  .filter(word=>/^[a-z0-9]{8,11}$/i.test(word)&&/\d/.test(word)&&!/x{3}/i.test(word));
};
/** Whose account the display's texts show: `other-account` when any full number in them is not the saved
 * one. A masked or partial number, or none, is `unreadable` and says nothing about whose account it is. */
export function shownNumber(texts:readonly string[],proof:AccountProof):'saved'|'other-account'|'unreadable'{
 const numbers=texts.flatMap(fullNumbers);
 if(!numbers.length)return 'unreadable';
 return numbers.every(number=>equalDigest(createHash('sha256').update(`${proof.salt}\0${number}`).digest('hex'),proof.identityDigest))?'saved':'other-account';
}

/** The node handles of United's current sign-in step; the shared orchestration
 * prepares them for credential entry (g0-contract.md section 6). */
export interface UnitedCredentialTargets {state:'identifier'|'password'|'credentials';username?:string;password?:string;submit:string}
interface FormView {node:string;visible:boolean;action:string|null;target:string|null;ariaLabel:string|null;inputs:ReadRow[];passwords:ReadRow[];newPassword:number;submits:ReadRow[];required:ReadRow[]}
interface View {state:PageState;blocked?:true;hasTarget?:true;form?:FormView;user?:ReadRow;password?:ReadRow;legacyUser?:ReadRow;logout:ReadRow[];signIn:ReadRow[]}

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
  return {...base,state:legacyUser?'credentials':password?'password':'identifier',form,...(user?{user}:{}),...(password?{password}:{}),...(legacyUser?{legacyUser}:{})};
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

 /** What kind of text each part of the last account display showed, for the sign-in evidence. */
 structure:string[]=[];
 /** Whose account the password step shows. The texts are judged here and go nowhere. */
 async shownAccount(proof:AccountProof|undefined):Promise<ShownAccount>{
  // The whole display with a space between all its text nodes, so text beside a button counts and stays
  // apart from it; and each innermost part on its own, where one number may be several text nodes.
  const [displays,parts]=await this.tab.query([{css:S.display,fields:['visible','text'],text:'slotted'},
   {css:`${S.display}:not(:has(*)),${S.display} :not(:has(*))`,fields:['tag','visible','text']}]) as [QueryResult,QueryResult];
  this.structure=parts.rows.filter(r=>clean(r.text)).slice(0,20).map(r=>`display ${r.tag} ${r.visible?'visible':'hidden'} ${displayTextKind(clean(r.text))}`);
  const texts=[...shown(displays.rows),...shown(parts.rows)].map(r=>clean(r.text)).filter(Boolean);
  if(!texts.length)return 'none';
  return proof?shownNumber(texts,proof):'account-unbound';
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
