import {AsyncLocalStorage} from 'node:async_hooks';
import path from 'node:path';
import {assertInstallationTarget, readInstallationConnection, type InstallationTarget} from '../../browser-extension/src/installation-target.js';
import {FlightError} from './errors.js';
import type {Connection} from '../../browser-extension/src/install.js';
import type {ExtensionBinding} from './extension-binding.js';

type Scope = {target: InstallationTarget; connection:Readonly<Connection>; binding?:Readonly<ExtensionBinding>; active: boolean;guard?:()=>void;/** A signed-out search's scope: the connection as transport only, no binding (signed-out spec). */transport?:true};
const scopes = new AsyncLocalStorage<Scope|undefined>();
/** A nested worker boundary must retain the first admitted identity and proof. */
export function assertNestedFlightScope(previous:Readonly<Scope>|undefined,next:Readonly<Scope>):void {
  if(previous&&(!previous.active||JSON.stringify(previous.target)!==JSON.stringify(next.target)||
      JSON.stringify(previous.connection)!==JSON.stringify(next.connection)||
      previous.binding&&JSON.stringify(previous.binding)!==JSON.stringify(next.binding)))throw new FlightError('ACCOUNT_BINDING_INVALID');
}
/** No ambient installation default. Detached work cannot retain a settled scope. */
export function flightInstallation(): InstallationTarget | undefined {
  const scope = scopes.getStore();
  if (scope && !scope.active) throw new FlightError('ACCOUNT_BINDING_INVALID');
  return scope?.target;
}
export function assertFlightTarget(target:InstallationTarget|undefined):void {
  if(target)assertInstallationTarget(target);
  const current=flightInstallation();
  if(current&&JSON.stringify(current)!==JSON.stringify(target))throw new FlightError('ACCOUNT_BINDING_INVALID');
}
export async function withFlightInstallation<T>(target: InstallationTarget | undefined, run: () => Promise<T>, expectedConnection?:Readonly<Connection>,expectedBinding?:Readonly<ExtensionBinding>,guard?:()=>void,transport=false): Promise<T> {
  if (target === undefined) return scopes.run(undefined,run);
  assertInstallationTarget(target);
  if(target.kind==='joint'&&(!guard||!expectedBinding&&!transport||expectedBinding&&transport||!expectedConnection))throw new FlightError('ACCOUNT_BINDING_INVALID');
  const inherited=flightOperationGuard();inherited?.();guard?.();
  const frozen = Object.freeze({...target});
  const connection=Object.freeze({...readInstallationConnection(frozen)});
  if(expectedConnection&&JSON.stringify(expectedConnection)!==JSON.stringify(connection))throw new FlightError('ACCOUNT_BINDING_INVALID');
  const scope: Scope = {target: frozen, connection,...(expectedBinding?{binding:Object.freeze({...expectedBinding})}:{}), active: true,...(transport?{transport:true as const}:{}),
    ...(guard?{guard:()=>{inherited?.();guard();}}:{})};
  assertNestedFlightScope(scopes.getStore(),scope);
  return scopes.run(scope, async () => {
    try { return await run(); } finally { scope.active = false; }
  });
}
/** Capture the original invocation, rather than reading a later ambient scope. */
export function flightOperationGuard(connection?:Pick<Connection,'port'|'token'|'extensionId'>):(()=>void)|undefined {
 const scope=scopes.getStore();
 if(!scope||scope.target.kind!=='joint')return;
 const check=()=>{
  if(!scope.active||!scope.guard||!scope.binding&&!scope.transport||connection&&
    (connection.port!==scope.connection.port||connection.token!==scope.connection.token||connection.extensionId!==scope.connection.extensionId))throw new FlightError('ACCOUNT_BINDING_INVALID');
  scope.guard();
 };
 check();return check;
}
export function scopedFlightConnection(target:InstallationTarget):Connection {
  flightInstallation();
  const connection=readInstallationConnection(target),scope=scopes.getStore();
  if(scope&&(JSON.stringify(scope.target)!==JSON.stringify(target)||JSON.stringify(scope.connection)!==JSON.stringify(connection)))throw new FlightError('ACCOUNT_BINDING_INVALID');
  return connection;
}
export function assertScopedFlightBinding(binding:ExtensionBinding|undefined):void {
  flightInstallation();
  const expected=scopes.getStore()?.binding;
  if(expected&&JSON.stringify(expected)!==JSON.stringify(binding))throw new FlightError('ACCOUNT_BINDING_INVALID');
}
export function flightCacheDirectory(directory: string, route = 'chrome', target = flightInstallation()): string {
  if (target) assertInstallationTarget(target);
  return target?.kind === 'joint' ? path.join(directory, '.flight-cache', 'joint', target.extensionId, route) : path.join(directory, '.flight-cache', route);
}
/** Private launcher flag only; exact once, never an endpoint or caller-supplied ID. */
export function flightInstallationArgs(args: readonly string[]): {args: string[]; target?:InstallationTarget} {
  const clean: string[] = []; let joint = false,extensionId:string|undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--installation') {
      if (joint || args[++i] !== 'joint') throw new FlightError('INVALID_INPUT');
      joint = true;
    } else if(args[i]==='--extension-id'){
      if(extensionId!==undefined||!args[i+1])throw new FlightError('INVALID_INPUT');
      extensionId=args[++i];
    } else if(args[i]!.startsWith('--installation=')||args[i]!.startsWith('--extension-id='))throw new FlightError('INVALID_INPUT');
    else clean.push(args[i]!);
  }
  if(!joint&&extensionId===undefined)return {args:clean};
  if(!joint||extensionId===undefined)throw new FlightError('INVALID_INPUT');
  const target:InstallationTarget={kind:'joint',extensionId};assertInstallationTarget(target);
  return {args:clean,target:Object.freeze(target)};
}
