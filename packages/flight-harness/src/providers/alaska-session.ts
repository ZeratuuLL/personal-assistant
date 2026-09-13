import type { Page } from "playwright-core";

export type SessionState = "authenticated" | "signed-out" | "challenge" | "unknown";

// Read only semantic evidence, never account text, input values, or storage.
export async function sessionState(page: Page): Promise<SessionState> {
  const visible = async (locator: ReturnType<Page["locator"]>) => locator.filter({ visible: true }).first().isVisible();
  if (await visible(page.getByRole("img", { name: /captcha/i })) ||
      await visible(page.getByText(/confirm you.re human|verify your identity|enter (?:the )?(?:verification|security) code/i))) return "challenge";
  if (new URL(page.url()).origin !== "https://www.alaskaair.com") return "unknown";
  const signIn = page.getByRole("link", { name: /^sign in$/i }).or(page.getByRole("button", { name: /^sign in$/i }));
  const signOut = page.getByRole("link", { name: /^sign out$|^log out$/i }).or(page.getByRole("button", { name: /^sign out$|^log out$/i }));
  if (await visible(signOut) && !(await visible(signIn))) return "authenticated";
  if (await visible(signIn) || await visible(page.locator('input[type="password"]'))) return "signed-out";
  return "unknown";
}
export async function inspectSession(page: Page): Promise<SessionState> {
  const direct = await sessionState(page);
  if (direct !== "unknown") return direct;
  const menu = page.getByRole("button", { name: "Sign-in or Profile", exact: true });
  if (await menu.isVisible()) {
    if (await menu.getAttribute('aria-expanded') !== 'true') await menu.click();
    try {
      await page.getByRole("link", { name: /^sign in$|^sign out$|^log out$/i })
        .or(page.getByRole("button", { name: /^sign in$|^sign out$|^log out$/i })).filter({visible: true}).first().waitFor({ timeout: 2_000 });
    } catch { /* Unknown page shape is handled explicitly below. */ }
    return sessionState(page);
  }
  return "unknown";
}
