import {readAccountBinding, accountBrowserDirectory} from './account-binding.js';
import { observeNetwork } from './network-diagnostics.js';
import { diagnosticStep, diagnosticBrowserProcess } from './diagnostics.js';
import type { AccountSource } from "./provider-routes.js";
import { chromium, webkit, type Page } from "playwright-core";
import fs from "node:fs";
import path from "node:path";
import { chromeExecutable, projectRoot } from "./config.js";
import { FlightError } from "./errors.js";
import { profiles, type ProfileStore } from "./profile.js";
export type BrowserEngine = "chrome" | "chrome-standard" | "webkit";
export async function withBrowser<T>(source: AccountSource, profile: string, headless: boolean, work: (page: Page) => Promise<T>, store: ProfileStore = profiles, engine: BrowserEngine = "chrome"): Promise<T> {
  diagnosticStep("profile-lock");
  return store.withLock(source, profile, async rootDirectory => {
    const binding=readAccountBinding(rootDirectory,source,profile);
    const directory=binding?accountBrowserDirectory(rootDirectory,binding.browserSubdir):rootDirectory;
    diagnosticStep("browser-launch");
    const launch = async () => {
      if (engine === "webkit") {
        // Keep incompatible engines out of each other's private browser data.
        const data = path.join(directory, ".webkit");
        const stat = fs.lstatSync(data, {throwIfNoEntry:false});
        if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw new FlightError("INVALID_INPUT");
        fs.mkdirSync(data, {recursive:true, mode:0o700});
        fs.chmodSync(data, 0o700);
        const installed = webkit.executablePath();
        const local = path.join(projectRoot, ".data", "playwright-browsers", path.basename(path.dirname(installed)), path.basename(installed));
        const executablePath = fs.existsSync(local) ? local : installed;
        if (!fs.existsSync(executablePath)) throw new FlightError("BROWSER_NOT_INSTALLED");
        return webkit.launchPersistentContext(data, {executablePath, headless, viewport:{width:1440,height:1000}});
      }
      if (engine === "chrome-standard") {
        // Preserve ordinary Chrome features and native credential protection.
        // Keep its automation indicator enabled; no fingerprint overrides.
        return chromium.launchPersistentContext(directory, {
          executablePath: chromeExecutable, headless, ignoreDefaultArgs: true,
          args: ["--user-data-dir=" + directory, "--remote-debugging-pipe",
            "--enable-automation", "--no-first-run", "--no-default-browser-check",
            "--restore-last-session", ...(headless ? ["--headless"] : [])],
          viewport: null,
        });
      }
      return chromium.launchPersistentContext(directory, {
      executablePath: chromeExecutable, headless, chromiumSandbox: true,
      // Preserve Chrome's OS credential protection, unlike Playwright test defaults.
      ignoreDefaultArgs: ["--password-store=basic", "--use-mock-keychain", "about:blank"],
      args: ["--restore-last-session"],
      viewport: { width: 1440, height: 1000 },
      });
    };
    const context = await launch().catch(error => {
      if (error instanceof FlightError) throw error;
      if (/signal=SIG(?:SEGV|ABRT|BUS)/.test(String(error))) {
        diagnosticStep('browser-native-crash');
        throw new FlightError('BROWSER_CRASHED');
      }
      throw new FlightError("UNEXPECTED_RESPONSE");
    });
    let closing = false;
    let disconnected = false;
    context.once('close', () => {
      disconnected = true;
      if (!closing) diagnosticStep('browser-disconnected');
    });
    if (engine !== 'webkit') {
      const cdp = await context.browser()?.newBrowserCDPSession().catch(() => undefined);
      if (cdp) {
        try {
          const process = (await cdp.send('SystemInfo.getProcessInfo')).processInfo.find(p => p.type === 'browser');
          if (process) diagnosticBrowserProcess(process.id);
        } catch { /* PID metadata must not obstruct the operation. */ }
        finally { await cdp.detach().catch(() => {}); }
      }
    }
    context.setDefaultTimeout(20_000);
    // Never navigate or overwrite a tab restored from the user's session.
    const owned = new Set<Page>();
    let stopObserving = () => {};
    const closeForSignal = () => { void context.close().catch(() => {}); };
    process.once('SIGINT', closeForSignal);
    process.once('SIGTERM', closeForSignal);
    const track = (page: Page) => { owned.add(page); page.on('popup', track); };
    try {
      const page = await context.newPage();
      track(page);
      stopObserving = observeNetwork(page, {alaska:'alaskaair.com',delta:'delta.com',united:'united.com'}[source]);
      return await work(page);
    }
    catch (error) {
      if (error instanceof FlightError) throw error;
      if (disconnected) throw new FlightError('BROWSER_CLOSED');
      // Playwright errors can contain filled values, page content, or token-bearing URLs.
      throw new FlightError("SITE_CHANGED");
    } finally {
      closing = true;
      stopObserving();
      process.off('SIGINT', closeForSignal);
      process.off('SIGTERM', closeForSignal);
      for (const page of [...owned].reverse()) {
        page.off('popup', track);
        await page.close().catch(() => {});
      }
      await context.close();
    }
  });
}
export async function navigate(page: Page, url: string): Promise<void> {
  diagnosticStep("navigation");
  const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 })
    .catch(() => { throw new FlightError("NETWORK_ERROR"); });
  if (response?.status() === 429) throw new FlightError("RATE_LIMITED");
  if (response?.status() === 403) { diagnosticStep("http-forbidden"); throw new FlightError("AUTH_INTERACTION_REQUIRED"); }
  if (response?.status() === 444) throw new FlightError("NETWORK_ERROR");
  if (response && response.status() >= 500) throw new FlightError("NETWORK_ERROR");
}
