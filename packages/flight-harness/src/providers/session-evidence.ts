import type {Page} from 'playwright-core';
export type AirlineSessionState = 'authenticated' | 'signed-out' | 'challenge' | 'unknown' | 'login-error';

// Only boolean semantic evidence leaves the page; no account text or input values.
export async function airlineSessionState(page: Page, config: {origin:string}): Promise<AirlineSessionState> {
  if (new URL(page.url()).origin !== config.origin) return 'unknown';
  const visible = (locator: ReturnType<Page['locator']>) => locator.filter({ visible: true }).first().isVisible();
  if (await visible(page.getByText(/access denied|verify you(?:'|’)?re human|verify you are human|confirm you(?:'|’)?re human|enter (?:the )?(?:verification|security) code/i)) ||
      await visible(page.getByRole('img', {name: /captcha/i})) ||
      await visible(page.locator('iframe[title*="challenge" i], iframe[title*="captcha" i]'))) return 'challenge';
  const signIn = page.getByRole('link', {name:/^(?:sign|log)\s*in$/i})
    .or(page.getByRole('button', {name:/^(?:sign|log)\s*in$/i}));
  const signOut = page.getByRole('link', {name:/^(?:sign|log)\s*out$/i})
    .or(page.getByRole('button', {name:/^(?:sign|log)\s*out$/i}));
  if (await visible(signOut) && !await visible(signIn)) return 'authenticated';
  if (await visible(signIn) || await visible(page.locator('input[type="password"]'))) return 'signed-out';
  return 'unknown';
}
