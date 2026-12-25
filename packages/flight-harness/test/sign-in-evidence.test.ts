// The readable record of a failed sign-in: what the page said is kept, personal values are not.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {callId,trace,traceDirectory} from '../../domain_api/request-trace.js';
import {SignInWatch,noteShownPage} from '../src/account/evidence.js';
import type {BoundPage} from '../src/account/sign-in.js';
import {redactPageText,redactPageUrl,writeSignInEvidence} from '../../domain_api/sign-in-evidence.js';

const store=()=>path.join(traceDirectory(),`${callId()}.sign-in.jsonl`);

test('page texts keep what the site says and lose who the account belongs to',()=>{
 const rows:[string,string][]=[
  ['We\'re sorry, the information you entered does not match our records. Please try again.','We\'re sorry, the information you entered does not match our records. Please try again.'],
  ['Your account is locked. Try again in 15 minutes.','Your account is locked. Try again in 15 minutes.'],
  ['Something went wrong (error SFAF1234)','Something went wrong (error SFAF1234)'],
  ['Forgot Password?','Forgot Password?'],
  ['Welcome back, Robin','Welcome back, [word]'],
  ['welcome back, robin','welcome back, [word]'],
  ['ROBIN EXAMPLE','[word] [word]'],
  ['李小明，请登录','[word],[word]'],
  ['Not Robin?','Not [word]?'],
  ['Continue as robin','Continue as [word]'],
  ['We sent a code to r***n@e***.com','We sent a code to [email]'],
  ['Code sent to (***) ***-1234','Code sent to [masked] [masked]'],
  ['MileagePlus number AB123456','MileagePlus number [number]'],
  ['Call 1 (800) 555-0100','Call [number]'],
  ['You have 350 miles','You have [number] miles'],
  ['Card ending in 42','Card ending in [number]'],
  ['We weren\'t able to log you in. Please check your login details and try again.','We weren\'t able to log you in. Please check your login details and try again.'],
  ['We weren\u2019t able to log you in. Please try again later.','We weren\u2019t able to log you in. Please try again later.'],
  ['The password you entered is incorrect. You have 3 attempts left.','The password you entered is incorrect. You have 3 attempts left.'],
  ['Your password is incorrect. Enter 8 to 20 characters.','Your password is incorrect. Enter 8 to 20 characters.'],
  ['Welcome back','Welcome back'],
  ['We sent a 6-digit code to your phone','We sent a 6-digit code to your phone'],
  ['Hi Chase. Something went wrong.','Hi [word]. Something went wrong.'],
  ['Not a member yet? Join now','Not a member yet? Join now'],
  ['Error code: SFAF1234','Error code: SFAF1234'],
  ['Your security code is a7f3kp','Your security code is [value]'],
  ['Enter code kxqpt7 now','Enter code [number] now'],
  ['Current points balance: 725','Current points balance: [number]'],
  ['Welcome back, Chase Gold','Welcome back, [word] [word]'],
  ['Account holder: robin smith','Account holder: [word] [word]'],
  ['First name: robin','First name: [word]'],
  ['Cookie: sid=abcxyz123','Cookie: [value]'],
  ['session abcdEfGhijkLMNopQrStUvWxYz','session [token]'],
  ['Your verification code: １２３４５６','Your verification code: [value]'],
  ['Your security code is ١٢٣٤٥٦','Your security code is [value]'],
  ['Member number: １２３４５６７８','Member number: [number]'],
  ['A code was sent to +١٨٠٠٥٥٥٠١٠٠','A code was sent to +[number]'],
  ['Authorization: Bearer abcdefghijk','Authorization: [value]'],
  ['Authorization: Custom abcdef ghijkl','Authorization: [value]'],
  ['X-Auth-Token: abcdefghijk','[word]: [value]'],
  ['invalid bearer abcdefghijk','invalid bearer [value]'],
  ['Your username, robin.smith, is not recognized.','Your username, [word], is not recognized.'],
  ['robin_smith and robin-smith','[word] and [word]'],
  ['Sign in at united.com with your one-time code','Sign in at united.com with your one-time code'],
  ['Your code is invalid.','Your code is invalid.'],
  ['ScreenShareWelcome to ScreenShare on united.com!During a phone conversation with an agent','ScreenShare Welcome to ScreenShare on united.com!During a phone conversation with an agent'],
  ['WelcomeRobin and robinSmith','Welcome [word] and [token]'],
  ['WelcomeChaseGold. Please sign in.','Welcome [word] [word]. Please sign in.'],
  ['WelcomeChase Gold. Please sign in.','Welcome [word] [word]. Please sign in.'],
  ['Welcome backChase Gold. Please sign in.','Welcome back [word] [word]. Please sign in.'],
  ['HiMcDonald Gold, sign in','Hi [word] [word], sign in'],
  ['Account holderChase Gold','Account [word] [word] [word]'],
  ['robinChase','[word] Chase'],
  ['use abSignCd or aBcDeFgH or signKqWvTz','use [token] or [token] or [token]'],
 ];
 for(const [given,expected] of rows)assert.equal(redactPageText(given),expected);
});

test('a greeting hides the name after it whatever separates them, and keeps the sentence that follows',()=>{
 assert.equal(redactPageText('Hi,robin smith. Please sign in.'),'Hi, [word] [word]. Please sign in.');
 assert.equal(redactPageText('Welcome,ChaseGold. Please sign in.'),'Welcome, [word] [word]. Please sign in.');
 assert.equal(redactPageText('united.comWelcomeChase Gold'),'united.com Welcome [word] [word]');
 for(const greeting of ['Welcome','Welcome back','Hi','Hello','Hey there','Good morning','Signed in as'])
  for(const between of [' ',',',', ',':',': ','!','! ','-',' - ','\u2014',' \u2013 ','.','\n',',\n',' | '])
   for(const name of ['robin smith','Robin Smith','ROBIN SMITH','Chase Gold','CHASE GOLD','ChaseGold','robin-smith gold','robin2 gold']){
    const text=`${greeting}${between}${name}. Please sign in.`,seen=redactPageText(text);
    assert.ok(!/robin|smith|chase|gold/i.test(seen)&&seen.endsWith('. Please sign in.')&&seen.startsWith(greeting),`${JSON.stringify(text)} became ${seen}`);
   }
 for(const text of ['WelcomeChase Gold','Welcomerobin smith','WELCOMECHASE GOLD','Hellorobin smith','HiChase Gold','Good morningChase Gold','united.comHi, Chase Gold','Hello! Welcome back, robin smith','Hello! Please log in as robin smith'])
  assert.ok(!/robin|smith|chase|gold/i.test(redactPageText(text)),redactPageText(text));
 for(const text of ['Welcome back','Welcome back!','Hello! Sign in','Hello! Something went wrong. Try again.','Welcome back. Enter your password','Welcome! Your account is locked.','Hi there! Please sign in','Welcome back - sign in to continue','Members are welcomed here'])
  assert.equal(redactPageText(text),text);
});

test('after an account label two words are hidden whatever they are, and an initial takes the next word with it',()=>{
 const rows:[string,string][]=[
  ['Continue as an nguyen','Continue as [word] [word]'],
  ['Account holder: an nguyen','Account holder: [word] [word]'],
  ['Signed in as can yilmaz','Signed in as [word] [word]'],
  ['Logged in as nguyen, an','Logged in as [word], [word]'],
  ['Name: can yilmaz. Please sign in.','Name: [word] [word]. Please sign in.'],
  ['Signed in as robin. Please sign in.','Signed in as [word]. Please sign in.'],
  ['Hi, A. Gold! Please verify your account.','Hi, [word]. [word]! Please verify your account.'],
  ['Hello! A. Gold','Hello! [word]. [word]'],
  ['Welcome J. R. Gold','Welcome [word]. [word]. [word]'],
  ['Your username is incorrect','Your username is incorrect'],
  ['The name or password is wrong','The name or password is wrong'],
  ['Welcome back! An error occurred.','Welcome back! An error occurred.'],
 ];
 for(const [given,expected] of rows)assert.equal(redactPageText(given),expected);
});

test('a page address keeps its path and query names, never a query value, fragment or number',()=>{
 assert.equal(redactPageUrl('https://signin.example.com/u/login?state=abc&error=denied#token=x'),'https://signin.example.com/u/login?state=&error=');
 assert.equal(redactPageUrl('https://www.example.com/en/us/member/123456789'),'https://www.example.com/en/us/member/[redacted]');
 assert.equal(redactPageUrl('https://signin.example.com/Robin.Smith/confirm/abcdEfGhijkLMNopQrStUvWxYz?code=1&robin=2'),'https://signin.example.com/[redacted]/confirm/[redacted]?code=');
 assert.equal(redactPageUrl('https://www.hilton.com/en/hilton-honors/guest/my-account/'),'https://www.hilton.com/en/hilton-honors/guest/my-account/');
 assert.equal(redactPageUrl('https://www.marriott.com/loyalty/myAccount/default.mi'),'https://www.marriott.com/loyalty/myAccount/default.mi');
 assert.ok(redactPageUrl('https://www.delta.com'+'/login'.repeat(4200))!.length<200);
 assert.equal(redactPageUrl('not an address'),undefined);
});

test('a record is private, redacted by the writer, joined to the call and carries the traced steps once',()=>{
 trace({source:'delta',operation:'search',stage:'sign-in',step:'credential-entry',phase:'point',cause:'credentials.dispatched.done',counts:{filled:1}});
 const event={source:'delta',step:'after-password',reason:'next-step',state:'credentials',httpStatus:200,
  page:{url:'https://www.delta.com/?state=1',alerts:['Hi Robin, please try again','Hi Robin, please try again'],headings:['Log in'],buttons:['Log In']}};
 writeSignInEvidence(event);writeSignInEvidence(event);
 const lines=fs.readFileSync(store(),'utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.equal(lines.length,1);
 const {at,steps,...rest}=lines[0];
 assert.match(at,/^\d{4}-.*Z$/);
 assert.deepEqual(rest,{call:callId(),source:'delta',step:'after-password',reason:'next-step',state:'credentials',url:'https://www.delta.com/?state=',httpStatus:200,
  alerts:['Hi [word], please try again'],headings:['Log in'],buttons:['Log In']});
 assert.equal(steps.length,1);assert.match(steps[0],/^\d\d:\d\d:\d\d\.\d{3}Z credential-entry credentials\.dispatched\.done filled=1$/);
 assert.equal(fs.statSync(store()).mode&0o777,0o600);
});

test('a trace record outside the closed contract never reaches the evidence',()=>{
 trace({source:'alaska',operation:'search',stage:'sign-in',step:'Robin Example',phase:'point'} as Parameters<typeof trace>[0]);
 writeSignInEvidence({source:'alaska',step:'sign-in-end',reason:'flow-timeout'});
 assert.deepEqual(JSON.parse(fs.readFileSync(store(),'utf8').trim().split('\n').at(-1)!).steps,[]);
});

test('more of the page is read only for a record, and a page an adapter refused is the one recorded',async()=>{
 const page=(document:string)=>({document}) as BoundPage,at=(path:string)=>({url:`https://www.united.com/${path}`,status:200});
 let reads=0;
 const watch=new SignInWatch('united',async(_page,shown)=>{reads++;return {...shown,headings:['Sign in',...shown.headings??[]]};});
 const last=()=>JSON.parse(fs.readFileSync(store(),'utf8').trim().split('\n').at(-1)!);
 const form=page('form');noteShownPage(form,{alerts:[],headings:[],buttons:['Continue']});
 await watch.seen(form,'password',at('login'));assert.equal(reads,0);
 await watch.write('handoff','saved-login-held');assert.equal(reads,1);
 assert.deepEqual([last().url,last().headings,last().buttons],['https://www.united.com/login',['Sign in'],['Continue']]);
 const denied=page('denied');noteShownPage(denied,{alerts:[],headings:['Access Denied'],buttons:[]});
 await assert.rejects(watch.on(denied,()=>at('account'),async()=>{throw new Error('access-blocked');}));
 await watch.write('sign-in-end','access-blocked');
 assert.deepEqual([last().url,last().headings,last().state],['https://www.united.com/account',['Sign in','Access Denied'],undefined]);
});

test('one record is bounded however much the page shows',()=>{
 writeSignInEvidence({source:'united',step:'sign-in-end',reason:'flow-timeout',page:{alerts:Array.from({length:50},(_,i)=>`problem${'s'.repeat(i)} \u0001`.repeat(300)),buttons:Array.from({length:500},(_,i)=>`button${'s'.repeat(i%40)}`),headings:Array.from({length:50},(_,i)=>`title${'s'.repeat(i)} \u0001`.repeat(80))},details:Array.from({length:50},(_,i)=>`part${'s'.repeat(i)} \u0001`.repeat(80))});
 const last=fs.readFileSync(store(),'utf8').trim().split('\n').at(-1)!;
 assert.ok(Buffer.byteLength(last)<=16_384);
 assert.ok(JSON.parse(last).alerts.length>=4);
});
