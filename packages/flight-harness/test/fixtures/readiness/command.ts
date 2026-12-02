// Runs one real flight command as its own process, for readiness.test.ts.
// The command entry, the routed search or session, the route coordinator and the
// credential recovery are the real ones. Only the browser host and the accessor
// are doubles: the accessor reports the verification prompt and then waits until
// this process's standard input closes, as it would wait on a person.
import fs from 'node:fs';
import path from 'node:path';
import type {callCredentialAccessor} from '../../../src/credential-accessor.js';
import type {AccountHost} from '../../../../credential-worker/src/extension-host.js';
import type {FlightSearch,SearchResult} from '../../../src/types.js';

const [mode,source,scratch]=process.argv.slice(2) as ['search'|'login','alaska'|'delta'|'united',string];
process.env.HOME=scratch;process.env.TMPDIR=path.join(scratch,'tmp');fs.mkdirSync(process.env.TMPDIR,{recursive:true});

const {main}=await import('../../../src/cli.js');
const {profiles}=await import('../../../src/profile.js');
const {adapterFor}=await import('../../../src/providers/registry.js');
const {routedSession}=await import('../../../src/providers/routed-session.js');
const {routedSearch}=await import('../../../src/route-search.js');
const {recoverRoutedCredentials}=await import('../../../src/credential-accessor.js');
const {SignedOutError}=await import('../../../src/errors.js');

profiles.create(source,'fixture');
const directory=profiles.require(source,'fixture');
const released=new Promise<void>(resolve=>{process.stdin.on('end',resolve);process.stdin.on('close',resolve);process.stdin.resume();});
const invoke:typeof callCredentialAccessor=async(_operation,_source,_profile,onVerification,_onEvidence,options)=>{
 onVerification?.();
 // The human step: nothing more happens until the test lets it end.
 await released;
 options?.onOutcome?.({version:2,helperPid:4242,startedAt:1,result:'failed',events:['worker-started','verification-ready','password-form-action'],source,route:options.route!,
  passwordSubmission:true,cleanup:'confirmed',human:'incomplete',disposition:'human-incomplete'});
 return 'failed';
};
const recover:typeof recoverRoutedCredentials=(s,p,route,context)=>recoverRoutedCredentials(s,p,route,context,invoke);
const proof={salt:'a'.repeat(64),identityDigest:'d'.repeat(64)};
const store={require:()=>directory,withLock:async<T>(_source:string,_profile:string,work:(directory:string)=>Promise<T>)=>work(directory)};
const session=routedSession(source,store,{
 connection:()=>({version:2,token:'0'.repeat(64),port:12345,publicKey:'synthetic-public-key',extensionId:'a'.repeat(32),extensionDirectory:'/synthetic/not-installed'}),
 proofs:()=>({expected:proof,binding:{...proof,version:2,transport:'extension',source,profile:'fixture',extensionId:'a'.repeat(32),establishedAt:1},cacheProvenance:'chrome:synthetic'}),
 host:async()=>({wait:async()=>{},close:async()=>{},run:(async()=>({status:'signed-out',stage:'session',lastPageState:'unobserved'})) as unknown as AccountHost['run']}),
 recover,step:()=>{},record:()=>{},
});
const search=(query:FlightSearch,options={}):Promise<SearchResult>=>routedSearch(source,directory,query,options,
 [{route:'chrome',cacheProvenance:()=>'chrome:synthetic',search:async()=>{throw new SignedOutError();}}],{recover,record:()=>{}});
if(mode==='login')adapterFor(source).login=session.login;
const argv=mode==='search'
 ?['search','--source',source,'--profile','fixture','--origin','SEA','--destination','SFO','--depart','2099-09-15','--refresh']
 :['auth','login','--source',source,'--profile','fixture'];
process.exitCode=await main(argv,mode==='search'?search:undefined);
