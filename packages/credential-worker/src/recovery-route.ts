// Non-secret routing contract shared by the CLI and signed worker. Credentials
// still travel exclusively through the helper's private stdin pipe.
type RecoveryBrowser = 'chrome';
type HumanPolicy = 'allow' | 'after-password';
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
      (source === 'delta' || source === 'united') && (route.humanPolicy === 'allow' || route.humanPolicy === 'after-password'));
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
  if (!validRecoveryRoute(source, route)) throw new Error('invalid-recovery-route');
  return route;
}

export function recoveryRouteArguments(source: string, route?: RecoveryRoute): string[] {
  if (route === undefined) return [];
  if (!validRecoveryRoute(source, route)) throw new Error('invalid-recovery-route');
  if (source === 'alaska') return [];
  return ['--browser', route.browser, '--human-policy', route.humanPolicy];
}

export function validPasswordSubmission(value: unknown): value is PasswordSubmission {
  return value === false || value === true || value === 'unknown';
}
