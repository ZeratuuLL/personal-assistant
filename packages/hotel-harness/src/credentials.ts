import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {callCredentialAccessor,CredentialClientError,type AccessorInvocationOptions,type AccessorOperation,type AccessorResult} from '../../credential-client/src/client.js';
import {Sessions,validate} from './session.js';
import {isHotelSource, type HotelSource} from './sources.js';
import {HotelError} from './errors.js';
import type {RecoveryEvent} from '../../credential-worker/src/outcome.js';

export type CredentialStoreUnavailableReason='not-enrolled'|'vault-locked'|'access-denied';
// Only a parsed native-helper result may construct this marker. Public error
// codes deliberately do not establish whether a password action occurred.
class CredentialStoreUnavailable extends HotelError {
 constructor(readonly reason:CredentialStoreUnavailableReason){
  super({'not-enrolled':'CREDENTIAL_SETUP_REQUIRED','vault-locked':'CREDENTIAL_LOCKED','access-denied':'CREDENTIAL_ACCESS_DENIED'}[reason] as HotelError['code']);
 }
}
export function credentialStoreUnavailable(error:unknown):CredentialStoreUnavailableReason|undefined{
 return error instanceof CredentialStoreUnavailable?error.reason:undefined;
}
export function helperFailure(result:AccessorResult):never{
  const code={
    'not-enrolled':'CREDENTIAL_SETUP_REQUIRED','vault-locked':'CREDENTIAL_LOCKED','access-denied':'CREDENTIAL_ACCESS_DENIED',
    'accessor-invalid':'CREDENTIAL_SETUP_REQUIRED','invalid-input':'PROFILE_MISMATCH','unsupported':'CREDENTIAL_RECOVERY_UNAVAILABLE',
    'profile-busy':'PROFILE_BUSY','credential-rejected':'CREDENTIAL_REJECTED','unknown-page':'LOGIN_UNCONFIRMED',
    'network-error':'NETWORK_ERROR','cancelled':'LOGIN_CANCELLED','verification-required':'VERIFICATION_REQUIRED',
    'migration-required':'CREDENTIAL_MIGRATION_REQUIRED','migration-incomplete':'CREDENTIAL_MIGRATION_INCOMPLETE',
    'interaction-required':'CREDENTIAL_ACCESS_DENIED','conflict':'CREDENTIAL_MIGRATION_CONFLICT',
    'cleanup-pending':'CREDENTIAL_MIGRATION_CLEANUP_PENDING','invalid-payload':'CREDENTIAL_INVALID_PAYLOAD',
    'accessor-update-required':'KEYCHAIN_ACCESSOR_UPDATE_REQUIRED','authorization-incomplete':'CREDENTIAL_AUTHORIZATION_NOT_PERSISTED',
  } as const;
  throw new HotelError(code[result as keyof typeof code]??'UNEXPECTED_RESPONSE');
}
export async function hotelCredentials(operation:AccessorOperation,source:HotelSource,profile:string,onVerification?:()=>void,onEvidence?:(events:RecoveryEvent[])=>void,options:AccessorInvocationOptions={}):Promise<AccessorResult>{
  if(!isHotelSource(source))throw new HotelError('INVALID_INPUT');
  validate(source,profile);
  if(options.hyattAccount!==undefined)throw new HotelError('INVALID_INPUT');
  const directory=new Sessions().ensure(source,profile);
  try{
    const result=await callCredentialAccessor(operation,source,profile,directory,onVerification,onEvidence,options);
    if(operation==='migrate'){
      if(result==='authorization-incomplete')throw new HotelError('CREDENTIAL_AUTHORIZATION_NOT_PERSISTED');
      if(result!=='enrolled')return helperFailure(result);
      return result;
    }
    if(result==='authenticated'||result==='enrolled'||operation==='status'&&result==='not-enrolled')return result;
    if((operation==='recover'||operation==='status'&&(source==='marriott'))&&(source==='hilton'||source==='marriott'||source==='ihg')&&(result==='not-enrolled'||result==='vault-locked'||result==='access-denied'))throw new CredentialStoreUnavailable(result);
    return helperFailure(result);
  }catch(error){
    if(error instanceof CredentialClientError&&error.workerInstallReason==='missing-capability')throw new HotelError(source==='hilton'?'CREDENTIAL_WORKER_UPDATE_REQUIRED':'CREDENTIAL_RECOVERY_UNAVAILABLE');
    if(error instanceof CredentialClientError)throw new HotelError(error.code==='KEYCHAIN_WORKER_UPDATE_REQUIRED'?(source==='ihg'?'IHG_WORKER_UPDATE_REQUIRED':'CREDENTIAL_WORKER_UPDATE_REQUIRED'):error.code==='KEYCHAIN_SETUP_REQUIRED'?'CREDENTIAL_SETUP_REQUIRED':error.code==='KEYCHAIN_ACCESS_DENIED'?'CREDENTIAL_ACCESS_DENIED':error.code);
    throw error;
  }
}


/** Additive worker capability, before native invocation. The native accessor
 * independently verifies the bundle signature and sealed manifest before stdin. */
export function requireSealedHotelWorker(manifestFile = path.join(os.homedir(),'Library','Application Support','Personal Assistant','PersonalAssistantWorker.app','Contents','Resources','worker','manifest.json')): void {
 try {
  const fd=fs.openSync(manifestFile,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try {
   const st=fs.fstatSync(fd);
   if(!st.isFile()||st.uid!==process.getuid?.()||st.size>4096)throw Error();
   const manifest=JSON.parse(fs.readFileSync(fd,'utf8'));
   if(manifest.hotelCredentialChannel!==1||manifest.accessorProtocol?.minimum!==3||manifest.accessorProtocol?.maximum!==3)throw Error();
  }finally{fs.closeSync(fd);}
 }catch{throw new HotelError('CREDENTIAL_WORKER_UPDATE_REQUIRED');}
}

/** N5 adapter for N4. Construction only reads public pins; it cannot pair, install,
 * read the worker's private identity, or turn the native failed status into auth. */
export async function connectorCredentials(options: {
 operation: import('./connector/operation.js').LocalHotelOperation;
 directory: string;
 document: () => Promise<import('../../browser-extension/src/hotel/connector/contract.js').Handle & {kind:'document'}>;
 pinDirectory?: string;
 invokeAccessor?: (source: string, profile: string, signal: AbortSignal) => Promise<AccessorResult>;
}): Promise<import('./connector/recovery.js').CredentialRecovery> {
 const {ReceiptConsumer}=await import('./connector/receipts.js');
 const {receiptAccess,workerIdentityDirectory,publishDispatch,abandonDispatch}=await import('../../credential-worker/src/hotel-credential-channel/store.js');
 const {canonical,liveTicket}=await import('../../browser-extension/src/hotel/connector/credentials/crypto.js');
 const {ConnectorError}=await import('./connector/client.js');
 const {runAccessor}=await import('../../credential-client/src/client.js');
 const operation=options.operation;
 const access=await receiptAccess(options.directory,options.pinDirectory??workerIdentityDirectory());
 let used=false;
 return {receipts:new ReceiptConsumer(access),invoke:async(ticket,signal,deadline)=>{
  liveTicket(ticket);
  if(used||!operation.suppressed||canonical(ticket.owner)!==canonical(operation.reference.owner)||ticket.provider!==operation.snapshot.source||ticket.expiresAt>deadline)throw new ConnectorError('effect-unknown');
  used=true;
  const dispatch={version:1 as const,ticket,document:await options.document()};
  if(signal.aborted||Date.now()>=deadline)throw new ConnectorError('cancelled');
  if(!options.invokeAccessor)requireSealedHotelWorker();
  publishDispatch(options.directory,dispatch);
  const controller=new AbortController(),abort=()=>controller.abort();
  signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
  const timer=setTimeout(abort,Math.max(1,deadline-Date.now()));
  try{
   // Exactly the existing native ABI. No ticket, key, receipt path or secret is
   // added to its arguments or environment; worker reads the private rendezvous.
   const source=operation.snapshot.source,profile=operation.snapshot.profile;
   const result=await (options.invokeAccessor??((source,profile,signal)=>runAccessor('recover',['recover',source,profile],{signal})))(source,profile,controller.signal);
   if(controller.signal.aborted)throw new ConnectorError('effect-unknown');
   if(result==='not-enrolled'||result==='vault-locked'||result==='access-denied')return 'credentials-unavailable';
   if(result!=='failed')throw new ConnectorError('receipt-invalid');
   return 'dispatched'; // N4 now consumes the receipt and obtains a fresh proof.
  }finally{clearTimeout(timer);signal.removeEventListener('abort',abort);abandonDispatch(options.directory,dispatch);}
 }};
}
