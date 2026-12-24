import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

// Find the same data directory when running source or compiled output, from any cwd.
function findRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  while (true) {
    const manifest = path.join(dir, "package.json");
    if (fs.existsSync(manifest) && JSON.parse(fs.readFileSync(manifest, "utf8")).name === "personal-assistant") return dir;
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error("Project root unavailable");
    dir = parent;
  }
}
export const projectRoot = findRoot();
export const profilesDir = path.join(os.homedir(), "Library", "Application Support", "Personal Assistant", "browser-profiles");
/** Signed-out captures, per source, outside every saved-profile directory (signed-out spec). */
export const signedOutDir = path.join(os.homedir(), "Library", "Application Support", "Personal Assistant", "flight-signed-out");
export const legacyProfilesDir =path.join(projectRoot, ".data", "browser-profiles");
