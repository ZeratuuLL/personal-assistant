// Non-secret routing contract shared by the CLI and signed worker. Credentials
// still travel exclusively through the helper's private stdin pipe.
import {assertInstallationTarget, type InstallationTarget} from '../../browser-extension/src/installation-target.js';

/** Strip only the complete fixed installation pair, before parsing source routes.
 * This performs no disk or credential access. Duplicate/partial pairs never fall back. */
export function parseRecoveryInstallation(source:string,args:readonly string[]):{target:InstallationTarget;args:string[]} {
  const values=new Map<string,string>(),rest:string[]=[];
  for(let index=0;index<args.length;index++){
    const key=args[index]!;
    if(key!=='--installation'&&key!=='--extension-id'){rest.push(key);continue;}
    if(values.has(key)||index+1>=args.length)throw new Error('invalid-installation');
    values.set(key,args[++index]!);
  }
  if(!values.size)return{target:{kind:'legacy'},args:rest};
  if(values.size!==2||values.get('--installation')!=='joint'||!['alaska','delta','united','ihg','hilton','marriott'].includes(source))throw new Error('invalid-installation');
  const target:unknown={kind:'joint',extensionId:values.get('--extension-id')};
  assertInstallationTarget(target);
  return{target:Object.freeze(target),args:rest};
}
/** The accessor's pinned prepared route: exactly one `--credential prepared` pair (joint only; the
 * accessor checked the worker's `preparedRecovery` capability). Any other value or a repeat fails. */
export function parsePreparedSelector(args:readonly string[]):{prepared:boolean;args:string[]} {
  const rest:string[]=[];let prepared=false;
  for(let index=0;index<args.length;index++){
    if(args[index]!=='--credential'){rest.push(args[index]!);continue;}
    if(prepared||args[index+1]!=='prepared')throw new Error('invalid-credential-route');
    prepared=true;index++;
  }
  return{prepared,args:rest};
}
type RecoveryBrowser = 'chrome';
// 'human-only' (Delta): the person signs in in the browser and no credential is entered. It runs
// in-process on the lane path only and never crosses the native argv (parse and arguments refuse it).
type HumanPolicy = 'allow' | 'after-password' | 'human-only';
export interface RecoveryRoute {browser: RecoveryBrowser; humanPolicy: HumanPolicy}
// Alaska has one route and takes no flags: the accessor accepts none for it.
export const impliedAlaskaRoute: RecoveryRoute = {browser: 'chrome', humanPolicy: 'allow'};
export type PasswordSubmission = false | true | 'unknown';

export function validRecoveryRoute(source: string, value: unknown): value is RecoveryRoute {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const route = value as Record<string, unknown>;
  return Object.keys(route).sort().join(',') === 'browser,humanPolicy' &&
    route.browser === 'chrome' &&
    (source === 'alaska' ? route.humanPolicy === 'allow' :
      (source === 'delta' || source === 'united') && (route.humanPolicy === 'allow' || route.humanPolicy === 'after-password') ||
      source === 'delta' && route.humanPolicy === 'human-only');
}

// Legacy invocations have no route flags. Explicit routes require the complete
// pair, preventing an accidental profile selector from choosing the browser.
export function parseRecoveryRoute(source: string, args: readonly string[]): RecoveryRoute | undefined {
  if (source === 'alaska') { if (args.length) throw new Error('invalid-recovery-route'); return {...impliedAlaskaRoute}; }
  if (!args.length) return undefined;
  if (args.length !== 4) throw new Error('invalid-recovery-route');
  const values = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i]!;
    if (!['--browser', '--human-policy'].includes(key) || values.has(key)) throw new Error('invalid-recovery-route');
    values.set(key, args[i + 1]!);
  }
  const route = {browser: values.get('--browser'), humanPolicy: values.get('--human-policy')};
  if (!validRecoveryRoute(source, route) || route.humanPolicy === 'human-only') throw new Error('invalid-recovery-route');
  return route;
}

export function recoveryRouteArguments(source: string, route?: RecoveryRoute): string[] {
  if (route === undefined) return [];
  if (!validRecoveryRoute(source, route) || route.humanPolicy === 'human-only') throw new Error('invalid-recovery-route');
  if (source === 'alaska') return [];
  return ['--browser', route.browser, '--human-policy', route.humanPolicy];
}

export function validPasswordSubmission(value: unknown): value is PasswordSubmission {
  return value === false || value === true || value === 'unknown';
}
