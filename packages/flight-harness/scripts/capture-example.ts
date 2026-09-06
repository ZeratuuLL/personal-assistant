import fs from "node:fs";
import path from "node:path";
import { withBrowser } from "../src/browser.js";
import { requireSession } from "../src/providers/alaska.js";
import { projectRoot } from "../src/config.js";
import { renderError, FlightError } from "../src/errors.js";

const directory = path.join(projectRoot, ".data", "flight-captures", "sea-sfo-2026-09-06_2026-09-10");
try {
  await withBrowser("alaska", "lifeng_wei", true, async page => {
    await requireSession(page);
    await page.getByRole("radio", { name: "Round trip", exact: true }).check();
    for (const [label, code] of [["From", "SEA"], ["To", "SFO"]]) {
      await page.getByRole("combobox", { name: label, exact: true }).fill(code!);
      await page.getByRole("option").filter({ hasText: new RegExp(`\\(${code}-`) }).first().click();
    }
    const dates = page.getByPlaceholder("MM/DD/YYYY");
    if (await dates.count() !== 2) throw new FlightError("SITE_CHANGED");
    await dates.nth(0).fill("09/06/2026", { force: true });
    await dates.nth(0).press("Tab");
    await dates.nth(1).fill("09/10/2026", { force: true });
    await dates.nth(1).press("Tab");
    if (await dates.nth(0).inputValue() !== "09/06/2026" || await dates.nth(1).inputValue() !== "09/10/2026") throw new FlightError("SITE_CHANGED");
    await page.getByRole("checkbox", { name: "Use points", exact: true }).uncheck();
    await page.getByRole("checkbox", { name: "Flexible dates", exact: true }).uncheck();
    // Capture only the search-data response. Never write headers, cookies, account
    // endpoints, full URLs, traces, or browser storage.
    const pending = page.waitForResponse(r => {
      const u = new URL(r.url());
      return u.origin === "https://www.alaskaair.com" && u.pathname === "/search/results/__data.json";
    }, { timeout: 60_000 }).then(async response => ({ status: response.status(), body: await response.text(), contentType: response.headers()["content-type"] }));
    // Attach the rejection handler immediately, including when clicking fails.
    const settled = pending.then(value => ({ value }), () => ({ value: undefined }));
    await page.getByRole("button", { name: "Search flights", exact: true }).click();
    const { value } = await settled;
    if (!value) throw new FlightError("SITE_CHANGED");
    if (value.status !== 200) throw new FlightError(value.status === 429 ? "RATE_LIMITED" : "UNEXPECTED_RESPONSE");
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.chmodSync(directory, 0o700);
    fs.writeFileSync(path.join(directory, "response.txt"), value.body, { mode: 0o600, flag: "wx" });
    fs.writeFileSync(path.join(directory, "metadata.json"), JSON.stringify({
      capturedAt: new Date().toISOString(), origin: "SEA", destination: "SFO", depart: "2026-09-06", returnDate: "2026-09-10", points: false,
      status: value.status, contentType: value.contentType, bytes: Buffer.byteLength(value.body),
      note: "Unreviewed private raw search response. Not a sanitized fixture or a confirmed fare quote.",
    }, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    console.log(`Saved search response (${Buffer.byteLength(value.body)} bytes). Private local capture; no response content printed.`);
  });
} catch (error) { const safe=renderError(error); console.error(safe.text); process.exitCode=safe.exitCode; }
