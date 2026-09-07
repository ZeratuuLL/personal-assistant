import { diagnosticStep } from './diagnostics.js';
import type { SourceName } from "./sources.js";
import { chromium, type Page } from "playwright-core";
import { chromeExecutable } from "./config.js";
import { FlightError } from "./errors.js";
import { profiles, type ProfileStore } from "./profile.js";
export async function withBrowser<T>(source: SourceName, profile: string, headless: boolean, work: (page: Page) => Promise<T>, store: ProfileStore = profiles): Promise<T> {
  diagnosticStep("profile-lock");
  return store.withLock(source, profile, async directory => {
    diagnosticStep("browser-launch");
    const context = await chromium.launchPersistentContext(directory, {
      executablePath: chromeExecutable, headless, chromiumSandbox: true,
      // Preserve Chrome's OS credential protection, unlike Playwright test defaults.
      ignoreDefaultArgs: ["--password-store=basic", "--use-mock-keychain"],
      viewport: { width: 1440, height: 1000 },
    }).catch(() => { throw new FlightError("UNEXPECTED_RESPONSE"); });
    context.setDefaultTimeout(20_000);
    try { return await work(context.pages()[0] ?? await context.newPage()); }
    catch (error) {
      if (error instanceof FlightError) throw error;
      // Playwright errors can contain filled values, page content, or token-bearing URLs.
      throw new FlightError("SITE_CHANGED");
    } finally { await context.close(); }
  });
}
export async function navigate(page: Page, url: string): Promise<void> {
  diagnosticStep("navigation");
  const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 })
    .catch(() => { throw new FlightError("NETWORK_ERROR"); });
  if (response?.status() === 429) throw new FlightError("RATE_LIMITED");
  if (response?.status() === 403) { diagnosticStep("http-forbidden"); throw new FlightError("AUTH_INTERACTION_REQUIRED"); }
  if (response && response.status() >= 500) throw new FlightError("NETWORK_ERROR");
}
