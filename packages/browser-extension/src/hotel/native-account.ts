import type {HiltonInspection} from './page.js';

export type HiltonNativeResult = {inspection:HiltonInspection;attempted:boolean};
export type HiltonNativeApplication = 'auth'|'guests'|'search';

// Serialized into MAIN. Only public configuration classification crosses worlds.
export function hiltonNativeConfig(): HiltonNativeApplication|'pending'|'unsupported' {
 if(location.origin!=='https://www.hilton.com')return 'unsupported';
 const own=(o:unknown,k:string):unknown=>{
  if(!o||typeof o!=='object')return undefined;
  const d=Object.getOwnPropertyDescriptor(o,k);
  return d&&Object.hasOwn(d,'value')?d.value:undefined;
 };
 const env=own(globalThis,'__ENV');
 if(!env||typeof env!=='object'||Object.getPrototypeOf(env)!==Object.prototype)return 'pending';
 const endpoint=own(env,'DX_GRAPHQL_CLIENT_URI'),app=own(env,'APP_NAME');
 const customerEndpoint=(value:unknown):boolean=>{
  if(typeof value!=='string'||value.length>512)return false;
  try{return new URL(value,location.origin).href==='https://www.hilton.com/graphql/customer';}
  catch{return false;}
 };
 if(app==='dx_shop_search_app'){
  const appId=own(env,'DX_AUTH_API_CUSTOMER_APP_ID');
  return typeof appId==='string'&&appId.length>0&&appId.length<=512&&customerEndpoint(endpoint)&&customerEndpoint(own(env,'BROWSER_DX_GQL_URI'))?'search':'unsupported';
 }
 if(app==='dx_guests_app'){
  const appId=own(env,'DX_AUTH_APP_ID_OHW'),customerAppId=own(env,'DX_AUTH_API_CUSTOMER_APP_ID');
  const validAppId=(value:unknown)=>typeof value==='string'&&value.length>0&&value.length<=512;
  return customerEndpoint(endpoint)&&(validAppId(appId)||validAppId(customerAppId))?'guests':'unsupported';
 }
 return customerEndpoint(endpoint)&&!!own(env,'DX_AUTH_APP_ID_OHW')&&(app===undefined||app===''||app==='dx_auth2_app')?'auth':'unsupported';
}

// Serialized into the pinned ISOLATED world. Tokens and guest IDs stay here.
// The shared guest query was observed in Hilton's auth app on 2026-09-14; each
// supported app still identifies itself in the request URL. This sends one
// ordinary account read and deliberately omits the SDK's refresh/logout paths.
export async function hiltonNativeAccount(application:HiltonNativeApplication):Promise<HiltonNativeResult> {
 let attempted=false;
 const result=(inspection:HiltonInspection):HiltonNativeResult=>({inspection:attempted&&inspection.state==='pending'?{state:'network-error',stage:'native-request-failed'}:inspection,attempted});
 if(application!=='auth'&&application!=='guests'&&application!=='search')return result({state:'site-changed',stage:'native-config-unsupported'});
 const validId=(value:unknown):value is string|number=>
  typeof value==='string'&&/^[1-9]\d{0,31}$/.test(value)||
  typeof value==='number'&&Number.isSafeInteger(value)&&value>0;
 const visible=(e:Element)=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden';
 if(location.origin!=='https://www.hilton.com')return result({state:'site-changed',stage:'origin-mismatch'});
 if(document.title==='Hilton Page Reference Code'||[...document.querySelectorAll('h1,h2,[role="alert"]')].some(e=>visible(e)&&/^(Access Denied|SOMETHING WENT WRONG|Verify you are human|Verify your identity)$/i.test((e.textContent??'').trim())))return result({state:'access-denied'});

 function metadata():{value:Record<string,unknown>|null;legacy:boolean;invalid:boolean} {
  const raw=document.cookie;
  if(typeof raw!=='string'||raw.length>65536)return {value:null,legacy:false,invalid:true};
  const matches:string[]=[];let legacy=false;
  for(const part of raw.split(';')){
   const at=part.indexOf('=');if(at<0)continue;
   const name=part.slice(0,at).trim();
   if(name==='webGuestMetadata')matches.push(part.slice(at+1).trim());
   if(name==='authentication'||name==='wso2AuthToken')legacy=true;
  }
  if(matches.length===0)return {value:null,legacy,invalid:false};
  const encoded=matches[0];
  if(matches.length!==1||encoded===undefined||encoded.length>8192)return {value:null,legacy,invalid:true};
  try{
   const value:unknown=JSON.parse(decodeURIComponent(encoded));
   if(!value||typeof value!=='object'||Array.isArray(value))throw Error();
   return {value:value as Record<string,unknown>,legacy,invalid:false};
  }catch{return {value:null,legacy,invalid:true};}
 }
 let before:ReturnType<typeof metadata>;
 try{before=metadata();}catch{return result({state:'site-changed',stage:'native-metadata-invalid'});}
 if(before.invalid)return result({state:'site-changed',stage:'native-metadata-invalid'});
 const value=before.value;
 if(!value){
  return result(before.legacy?{state:'site-changed',stage:'native-legacy-unsupported'}:{state:'pending',stage:'native-session-missing'});
 }
 const guestId=value.guestId;
 if(value.webGuestTokenType!=='user'||value.userRealm==='corp'||!validId(guestId)){
  const signInForm=location.pathname==='/en/hilton-honors/login/'&&[...document.querySelectorAll('input[type="password"]')].some(password=>{
   const form=password.closest('form');
   return visible(password)&&!!form&&[...form.querySelectorAll('input[type="text"],input[type="email"]')].some(visible)&&[...form.querySelectorAll('button,input[type="submit"]')].some(button=>visible(button)&&(button.matches('input[type="submit"]')||/^sign in$/i.test((button.textContent??'').trim())));
  });
  if(!before.legacy&&value.userRealm!=='corp'&&['app','tempLogin'].includes(String(value.webGuestTokenType))&&signInForm)return result({state:'signed-out'});
  return result({state:'site-changed',stage:'native-session-unsupported'});
 }

 const query="query guest($guestId: BigInt!, $language: String!) {\n  guest(guestId: $guestId, language: $language) {\n    guestId\n    userName\n    hhonors {\n      hhonorsNumber\n      isFamilyAndFriends\n      isLongTenure10\n      isLTAMember\n      isSMBMember\n      isTeamMember\n      isTeamMemberSpouse\n      isOwner\n      isLongTenure20\n      isOwnerHGV\n      isOwnerHGVNew\n      isB2BMember\n      programAccountsDetail {\n        programAccountSummary(filter: {accountStatus: \"active\"}) {\n          accountId\n          accountName\n          accountType\n          memberId\n        }\n        programAccountEntryUrl {\n          url\n          label\n        }\n      }\n      summary {\n        points: totalPointsFmt\n        tier\n        tierName\n        totalPoints\n        totalPointsFmt\n      }\n      packages {\n        packageName\n      }\n    }\n    personalinfo {\n      name {\n        firstName @toTitleCase\n        lastName @toTitleCase\n        nameFmt @toTitleCase\n        nameLocalizations {\n          firstName\n          lastName\n          nameFmt\n        }\n      }\n      emails(filter: {preferred: true}) {\n        emailAddressHashed\n      }\n    }\n  }\n}";
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
 try{
  attempted=true;
  const appName=application==='auth'?'dx_auth2_app':application==='guests'?'dx_guests_app':'dx_shop_search_app';
  const response=await fetch(`https://www.hilton.com/graphql/customer?appName=${appName}&operationName=guest`,{
   method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal,
   headers:{'Content-Type':'application/json; charset=utf-8','Accept':'application/json; charset=utf-8','dx-platform':'web'},
   body:JSON.stringify({query,variables:{guestId,language:'en'},operationName:'guest'}),
  });
  if(response.status!==200){
   controller.abort();
   return result(response.status===401?{state:'signed-out'}:response.status===403?{state:'access-denied'}:{state:'network-error',stage:'native-request-failed'});
  }
  if(!/^application\/(?:[a-z0-9.+-]+\+)?json\b/i.test(response.headers.get('content-type')??'')||response.headers.get('dx-completeness')==='0'||!response.body){controller.abort();return result({state:'site-changed',stage:'native-response-invalid'});}
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let length=0;
  while(true){
   const part=await reader.read();if(part.done)break;
   length+=part.value.byteLength;
   if(length>262144){controller.abort();void reader.cancel().catch(()=>{});return result({state:'site-changed',stage:'native-response-invalid'});}
   chunks.push(part.value);
  }
  const bytes=new Uint8Array(length);let at=0;
  for(const chunk of chunks){bytes.set(chunk,at);at+=chunk.byteLength;}
  let payload:unknown;
  try{payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
  catch{return result({state:'site-changed',stage:'native-response-invalid'});}
  if(!payload||typeof payload!=='object'||Array.isArray(payload))return result({state:'site-changed',stage:'native-response-invalid'});
  const body=payload as {errors?:unknown;data?:{guest?:{guestId?:unknown;hhonors?:{hhonorsNumber?:unknown}}}};
  if(Object.hasOwn(body,'errors')&&(!Array.isArray(body.errors)||body.errors.length>0))return result({state:'site-changed',stage:'native-response-invalid'});
  const guest=body.data?.guest,member=guest?.hhonors?.hhonorsNumber;
  if(!validId(guest?.guestId)||String(guest.guestId)!==String(guestId))return result({state:'site-changed',stage:'native-response-invalid'});
  if(!(typeof member==='string'&&/^\d{4,32}$/.test(member)||typeof member==='number'&&Number.isSafeInteger(member)&&member>0&&/^\d{4,32}$/.test(String(member))))return result({state:'site-changed',stage:'member-identity-invalid'});
  const after=metadata();
  if(location.origin!=='https://www.hilton.com'||after.invalid||after.value?.webGuestTokenType!=='user'||after.value.userRealm!==value.userRealm||!validId(after.value.guestId)||String(after.value.guestId)!==String(guestId))return result({state:'site-changed',stage:'native-session-changed'});
  return result({state:'authenticated',identity:String(member)});
 }catch{return result({state:'network-error',stage:'native-request-failed'});}
 finally{clearTimeout(timer);}
}
