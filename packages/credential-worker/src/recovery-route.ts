// Non-secret routing contract shared by the CLI and signed worker. Credentials
// still travel exclusively through the helper's private stdin pipe.
export type RecoveryBrowser = 'chrome' | 'firefox';
export type HumanPolicy = 'allow' | 'after-password';
export interface RecoveryRoute {browser: RecoveryBrowser; humanPolicy: HumanPolicy}
export type PasswordSubmission = false | true | 'unknown';

export function validRecoveryRoute(source: string, value: unknown): value is RecoveryRoute {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const route = value as Record<string, unknown>;
  return Object.keys(route).sort().join(',') === 'browser,humanPolicy' &&
    (route.browser === 'chrome' || source === 'delta' && route.browser === 'firefox') &&
    (source === 'delta' || source === 'united') &&
    (route.humanPolicy === 'allow' || route.humanPolicy === 'after-password');
}

// Legacy invocations have no route flags. Explicit routes require the complete
// pair, preventing an accidental profile selector from choosing the browser.
export function parseRecoveryRoute(source: string, args: readonly string[]): RecoveryRoute | undefined {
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

// Hyatt's only mode argument is the explicit first-login bootstrap selected by
// the harness after a positively signed-out unbound preflight. No mode is bound.
export type HyattAccountMode = 'bootstrap';
export const hyattBootstrapArguments = ['--hyatt-account', 'bootstrap'] as const;
export function parseWorkerArguments(source: string, args: readonly string[]): {route?: RecoveryRoute; hyattAccount?: HyattAccountMode} {
  if (source === 'hyatt') {
    if (!args.length) return {};
    if (args.length === 2 && args[0] === hyattBootstrapArguments[0] && args[1] === hyattBootstrapArguments[1]) return {hyattAccount: 'bootstrap'};
    throw new Error('invalid-recovery-route');
  }
  const route = parseRecoveryRoute(source, args);
  return route ? {route} : {};
}

export function recoveryRouteArguments(source: string, route?: RecoveryRoute): string[] {
  if (route === undefined) return [];
  if (!validRecoveryRoute(source, route)) throw new Error('invalid-recovery-route');
  return ['--browser', route.browser, '--human-policy', route.humanPolicy];
}

export function validPasswordSubmission(value: unknown): value is PasswordSubmission {
  return value === false || value === true || value === 'unknown';
}
